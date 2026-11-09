"""Pure URL and header helpers for the public deployment smoke command."""

from urllib.parse import urlparse, urlunparse


def normalize_base_url(base_url: str) -> str:
    parsed = urlparse(base_url.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("base URL must be an absolute http(s) URL")
    return base_url.strip().rstrip("/")


def health_url(base_url: str) -> str:
    return f"{normalize_base_url(base_url)}/api/health"


def spa_url(base_url: str) -> str:
    return f"{normalize_base_url(base_url)}/"


def websocket_url(base_url: str) -> str:
    parsed = urlparse(normalize_base_url(base_url))
    scheme = "wss" if parsed.scheme == "https" else "ws"
    path = f"{parsed.path.rstrip('/')}/ws"
    return urlunparse((scheme, parsed.netloc, path, "", "", ""))


def access_headers(client_id: str | None, client_secret: str | None) -> dict[str, str]:
    client_id = (client_id or "").strip()
    client_secret = (client_secret or "").strip()
    if not client_id and not client_secret:
        return {}
    if not client_id or not client_secret:
        raise ValueError("CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET must be set together")
    return {
        "CF-Access-Client-Id": client_id,
        "CF-Access-Client-Secret": client_secret,
    }
