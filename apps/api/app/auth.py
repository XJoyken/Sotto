"""Google OAuth, the signed login session, and the current-user seam."""

import logging
from collections.abc import Mapping
from datetime import datetime
from typing import Protocol, cast
from urllib.parse import urlparse

from authlib.integrations.starlette_client import OAuth
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel
from starlette.websockets import WebSocket

from app.config import Settings
from app.sessions import Clock
from app.users import GoogleIdentity, User, UserStore

logger = logging.getLogger(__name__)


class GoogleOAuthError(RuntimeError):
    """Raised when Google does not return a usable identity."""


class GoogleOAuth(Protocol):
    """The small OAuth seam the auth routes depend on."""

    async def authorize_redirect(
        self,
        request: Request,
        redirect_uri: str,
    ) -> Response: ...

    async def fetch_identity(self, request: Request) -> GoogleIdentity: ...


class AuthlibGoogleOAuth:
    """Authlib-backed Google client for the server-side code flow."""

    def __init__(self, client_id: str, client_secret: str) -> None:
        oauth = OAuth()
        oauth.register(
            name="google",
            client_id=client_id,
            client_secret=client_secret,
            server_metadata_url=(
                "https://accounts.google.com/.well-known/openid-configuration"
            ),
            client_kwargs={"scope": "openid email profile"},
        )
        self._client = oauth.google

    async def authorize_redirect(
        self,
        request: Request,
        redirect_uri: str,
    ) -> Response:
        return cast(
            Response,
            await self._client.authorize_redirect(request, redirect_uri),
        )

    async def fetch_identity(self, request: Request) -> GoogleIdentity:
        token = await self._client.authorize_access_token(request)
        userinfo = token.get("userinfo")
        if userinfo is None:
            response = await self._client.get("userinfo", token=token)
            response.raise_for_status()
            userinfo = response.json()
        return google_identity_from_userinfo(userinfo)


def build_google_oauth(settings: Settings) -> GoogleOAuth | None:
    """Build the Google client only when both credentials are configured."""

    if settings.google_client_id is None or settings.google_client_secret is None:
        return None
    client_id = settings.google_client_id.strip()
    client_secret = settings.google_client_secret.get_secret_value().strip()
    if not client_id or not client_secret:
        return None
    return AuthlibGoogleOAuth(client_id, client_secret)


def google_identity_from_userinfo(
    userinfo: Mapping[str, object],
) -> GoogleIdentity:
    """Validate the profile fields Sotto needs from Google."""

    google_sub = userinfo.get("sub")
    email = userinfo.get("email")
    if not isinstance(google_sub, str) or not google_sub:
        raise GoogleOAuthError("Google не вернул идентификатор пользователя.")
    if not isinstance(email, str) or not email:
        raise GoogleOAuthError("Google не вернул email пользователя.")
    if userinfo.get("email_verified") not in (True, "true"):
        raise GoogleOAuthError("Google не подтвердил email пользователя.")
    return GoogleIdentity(
        google_sub=google_sub,
        email=email,
        name=_optional_text(userinfo.get("name")),
        picture_url=_optional_text(userinfo.get("picture")),
    )


class CurrentUserProvider(Protocol):
    """Resolves the authenticated user for HTTP and WebSocket requests."""

    def resolve_http(self, request: Request) -> User | None: ...

    def resolve_websocket(self, websocket: WebSocket) -> User | None: ...


class SessionCookieUserProvider:
    """Reads the user id from the signed login session."""

    def __init__(self, users: UserStore) -> None:
        self._users = users

    def resolve_http(self, request: Request) -> User | None:
        return self._resolve(request.session)

    def resolve_websocket(self, websocket: WebSocket) -> User | None:
        return self._resolve(websocket.session)

    def _resolve(self, session: Mapping[str, object]) -> User | None:
        user_id = session.get("user_id")
        if not isinstance(user_id, str):
            return None
        return self._users.get(user_id)


class AuthModel(BaseModel):
    """REST auth payloads use camelCase like the rest of the browser contract."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        validate_by_alias=True,
        validate_by_name=True,
        serialize_by_alias=True,
    )


class AuthConfigResponse(AuthModel):
    google: bool


class UserResponse(AuthModel):
    id: str
    email: str
    name: str | None
    picture_url: str | None
    tariff: str
    subscription_expires_at: datetime | None
    created_at: datetime

    @classmethod
    def from_user(cls, user: User) -> "UserResponse":
        return cls(
            id=user.id,
            email=user.email,
            name=user.name,
            picture_url=user.picture_url,
            tariff=user.tariff,
            subscription_expires_at=user.subscription_expires_at,
            created_at=user.created_at,
        )


def is_safe_next(path: str | None) -> bool:
    """Allow only local absolute paths as OAuth post-login redirects."""

    if not path or not path.startswith("/") or path.startswith("//"):
        return False
    if "\\" in path:
        return False
    parsed = urlparse(path)
    return parsed.scheme == "" and parsed.netloc == ""


def create_auth_router(
    *,
    settings: Settings,
    users: UserStore,
    current_user: CurrentUserProvider,
    google_oauth: GoogleOAuth | None,
    clock: Clock,
) -> APIRouter:
    """Build the auth routes around injected OAuth and user dependencies."""

    router = APIRouter(prefix="/api/auth", tags=["auth"])

    @router.get("/config", response_model=AuthConfigResponse)
    def auth_config() -> AuthConfigResponse:
        return AuthConfigResponse(google=google_oauth is not None)

    @router.get("/google/login")
    async def google_login(request: Request) -> Response:
        if google_oauth is None:
            return RedirectResponse("/login?error=not_configured", status_code=303)
        next_path = request.query_params.get("next")
        if is_safe_next(next_path):
            request.session["post_login_next"] = next_path
        else:
            request.session.pop("post_login_next", None)
        try:
            return await google_oauth.authorize_redirect(
                request,
                settings.google_redirect_uri,
            )
        except Exception:
            logger.exception("google oauth redirect failed")
            request.session.pop("post_login_next", None)
            return RedirectResponse("/login?error=oauth", status_code=303)

    @router.get("/google/callback")
    async def google_callback(request: Request) -> Response:
        if google_oauth is None:
            return RedirectResponse("/login?error=not_configured", status_code=303)
        try:
            identity = await google_oauth.fetch_identity(request)
            user = users.upsert_google_user(identity, clock.now())
        except Exception:
            logger.exception("google oauth callback failed")
            request.session.pop("post_login_next", None)
            return RedirectResponse("/login?error=oauth", status_code=303)

        request.session["user_id"] = user.id
        next_path = request.session.pop("post_login_next", "/")
        if not isinstance(next_path, str) or not is_safe_next(next_path):
            next_path = "/"
        return RedirectResponse(next_path, status_code=303)

    @router.get("/me", response_model=UserResponse)
    def me(request: Request) -> UserResponse:
        user = current_user.resolve_http(request)
        if user is None:
            raise HTTPException(status_code=401, detail="Требуется вход.")
        return UserResponse.from_user(user)

    @router.post("/logout", status_code=204)
    def logout(request: Request) -> Response:
        request.session.clear()
        return Response(status_code=204)

    return router


def _optional_text(value: object) -> str | None:
    return value if isinstance(value, str) and value else None
