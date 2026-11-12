from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI, Request, Response
from fastapi.responses import RedirectResponse
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.auth import GoogleOAuthError, google_identity_from_userinfo
from app.config import Settings
from app.main import create_app
from app.users import GoogleIdentity, SQLiteUserStore


class FakeClock:
    def __init__(self) -> None:
        self._now = datetime(2026, 1, 1, 10, 0, tzinfo=UTC)

    def now(self) -> datetime:
        return self._now

    def advance(self, delta: timedelta) -> None:
        self._now += delta


class FakeGoogleOAuth:
    def __init__(self, identity: GoogleIdentity | None = None) -> None:
        self.identity = identity or GoogleIdentity(
            google_sub="google-sub-1",
            email="alice@example.com",
            name="Alice",
            picture_url="https://example.com/alice.png",
        )
        self.error: Exception | None = None
        self.redirects: list[str] = []

    async def authorize_redirect(
        self,
        request: Request,
        redirect_uri: str,
    ) -> Response:
        request.session["oauth_state"] = "fake-state"
        self.redirects.append(redirect_uri)
        return RedirectResponse("https://accounts.google.com/fake", status_code=302)

    async def fetch_identity(self, request: Request) -> GoogleIdentity:
        if self.error is not None:
            raise self.error
        return self.identity


def _settings(*, secure: bool = False) -> Settings:
    return Settings(
        session_secret=SecretStr("x" * 40 if secure else "test-session-secret"),
        session_cookie_secure=secure,
        sqlite_path=":memory:",
        google_redirect_uri="http://test/api/auth/google/callback",
    )


def _app(
    *,
    oauth: FakeGoogleOAuth | None,
    store: SQLiteUserStore,
    settings: Settings | None = None,
) -> FastAPI:
    return create_app(
        settings=settings if settings is not None else _settings(),
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        user_store=store,
        google_oauth=oauth,
    )


def _login(client: TestClient, *, next_path: str | None = None) -> Any:
    url = "/api/auth/google/login"
    if next_path is not None:
        url = f"{url}?next={next_path}"
    return client.get(url, follow_redirects=False)


def _callback(client: TestClient) -> Any:
    return client.get("/api/auth/google/callback", follow_redirects=False)


def test_auth_config_reports_whether_google_is_configured() -> None:
    store = SQLiteUserStore(":memory:")
    with TestClient(_app(oauth=None, store=store)) as client:
        assert client.get("/api/auth/config").json() == {"google": False}

    store = SQLiteUserStore(":memory:")
    with TestClient(_app(oauth=FakeGoogleOAuth(), store=store)) as client:
        assert client.get("/api/auth/config").json() == {"google": True}


def test_me_returns_null_without_a_login_session() -> None:
    store = SQLiteUserStore(":memory:")
    with TestClient(_app(oauth=None, store=store)) as client:
        response = client.get("/api/auth/me")
        assert response.status_code == 200
        assert response.json() is None


def test_google_login_creates_a_user_and_me_returns_the_public_profile() -> None:
    store = SQLiteUserStore(":memory:")
    oauth = FakeGoogleOAuth()
    with TestClient(_app(oauth=oauth, store=store)) as client:
        login = _login(client, next_path="/subscriptions")
        assert login.status_code == 302
        assert login.headers["location"] == "https://accounts.google.com/fake"
        assert oauth.redirects == ["http://test/api/auth/google/callback"]

        callback = _callback(client)
        assert callback.status_code == 303
        assert callback.headers["location"] == "/subscriptions"

        response = client.get("/api/auth/me")
        assert response.status_code == 200
        payload = response.json()
        assert payload["email"] == "alice@example.com"
        assert payload["name"] == "Alice"
        assert payload["pictureUrl"] == "https://example.com/alice.png"
        assert payload["tariff"] == "free"
        assert payload["subscriptionExpiresAt"] is None
        assert payload["createdAt"].startswith("2026-01-01T10:00:00")
        assert "google_sub" not in payload
        assert "googleSub" not in payload

        user = store.get(payload["id"])
        assert user is not None
        assert user.google_sub == "google-sub-1"


def test_repeat_login_updates_the_same_user() -> None:
    store = SQLiteUserStore(":memory:")
    oauth = FakeGoogleOAuth()
    with TestClient(_app(oauth=oauth, store=store)) as client:
        _login(client)
        _callback(client)
        first = client.get("/api/auth/me").json()

        oauth.identity = replace(
            oauth.identity,
            email="alice.new@example.com",
            name="Alice Updated",
        )
        _callback(client)
        second = client.get("/api/auth/me").json()

        assert second["id"] == first["id"]
        assert second["email"] == "alice.new@example.com"
        assert second["name"] == "Alice Updated"


def test_logout_clears_the_login_session() -> None:
    store = SQLiteUserStore(":memory:")
    with TestClient(_app(oauth=FakeGoogleOAuth(), store=store)) as client:
        _login(client)
        _callback(client)
        assert client.get("/api/auth/me").status_code == 200

        assert client.post("/api/auth/logout").status_code == 204
        assert client.get("/api/auth/me").json() is None


def test_login_without_google_credentials_redirects_to_a_clear_error() -> None:
    store = SQLiteUserStore(":memory:")
    with TestClient(_app(oauth=None, store=store)) as client:
        response = _login(client)
        assert response.status_code == 303
        assert response.headers["location"] == "/login?error=not_configured"


def test_oauth_failure_redirects_to_the_login_page() -> None:
    store = SQLiteUserStore(":memory:")
    oauth = FakeGoogleOAuth()
    oauth.error = GoogleOAuthError("bad token")
    with TestClient(_app(oauth=oauth, store=store)) as client:
        response = _callback(client)
        assert response.status_code == 303
        assert response.headers["location"] == "/login?error=oauth"
        assert client.get("/api/auth/me").json() is None


def test_unsafe_next_is_ignored() -> None:
    store = SQLiteUserStore(":memory:")
    with TestClient(_app(oauth=FakeGoogleOAuth(), store=store)) as client:
        _login(client, next_path="https://evil.example/steal")
        callback = _callback(client)
        assert callback.headers["location"] == "/"


def test_next_without_a_value_returns_to_the_root() -> None:
    store = SQLiteUserStore(":memory:")
    with TestClient(_app(oauth=FakeGoogleOAuth(), store=store)) as client:
        _login(client)
        callback = _callback(client)
        assert callback.headers["location"] == "/"


def test_secure_cookie_attributes_are_set_for_production() -> None:
    store = SQLiteUserStore(":memory:")
    with TestClient(
        _app(oauth=FakeGoogleOAuth(), store=store, settings=_settings(secure=True))
    ) as client:
        response = _callback(client)
        cookie = response.headers.get("set-cookie", "")

    lowered = cookie.lower()
    assert "sotto_session=" in lowered
    assert "httponly" in lowered
    assert "samesite=lax" in lowered
    assert "secure" in lowered


def test_secure_cookie_requires_a_real_session_secret() -> None:
    with pytest.raises(RuntimeError, match="SESSION_SECRET"):
        create_app(
            settings=Settings(
                session_cookie_secure=True,
                session_secret=SecretStr("sotto-dev-session-secret-change-me"),
                sqlite_path=":memory:",
            ),
            sweeper_interval_seconds=None,
        )


def test_google_identity_validation() -> None:
    identity = google_identity_from_userinfo(
        {
            "sub": "google-sub-1",
            "email": "alice@example.com",
            "email_verified": True,
            "name": "Alice",
            "picture": "https://example.com/alice.png",
        }
    )
    assert identity.google_sub == "google-sub-1"
    assert identity.email == "alice@example.com"
    assert identity.name == "Alice"
    assert identity.picture_url == "https://example.com/alice.png"

    with pytest.raises(GoogleOAuthError):
        google_identity_from_userinfo({"email": "alice@example.com"})
    with pytest.raises(GoogleOAuthError):
        google_identity_from_userinfo({"sub": "s", "email": "a@example.com"})
    with pytest.raises(GoogleOAuthError):
        google_identity_from_userinfo(
            {"sub": "s", "email": "a@example.com", "email_verified": False}
        )
