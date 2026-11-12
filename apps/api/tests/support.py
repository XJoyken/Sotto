from datetime import UTC, datetime
from typing import Any

from fastapi import FastAPI, Request
from starlette.websockets import WebSocket

from app.auth import CurrentUserProvider
from app.main import create_app
from app.users import User

TEST_USER_ID = "test-user"
TEST_USER = User(
    id=TEST_USER_ID,
    google_sub="test-google-sub",
    email="test@example.com",
    name="Test User",
    picture_url=None,
    tariff="free",
    subscription_expires_at=None,
    created_at=datetime(2026, 1, 1, 10, 0, tzinfo=UTC),
    updated_at=datetime(2026, 1, 1, 10, 0, tzinfo=UTC),
    last_login_at=datetime(2026, 1, 1, 10, 0, tzinfo=UTC),
)


class StaticUserProvider(CurrentUserProvider):
    """Test adapter that authenticates every HTTP and WebSocket call."""

    def __init__(self, user: User = TEST_USER) -> None:
        self._user = user

    def resolve_http(self, request: Request) -> User | None:
        return self._user

    def resolve_websocket(self, websocket: WebSocket) -> User | None:
        return self._user


def create_test_app(**kwargs: Any) -> FastAPI:
    """Build the app with a fixed user and no sweeper by default."""

    kwargs.setdefault("sweeper_interval_seconds", None)
    kwargs["current_user_provider"] = StaticUserProvider()
    return create_app(**kwargs)
