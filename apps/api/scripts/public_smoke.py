"""Check the public Sotto deployment over HTTPS and WebSocket.

Usage (from the repository root):

    npm run smoke:public -- --base-url https://sotto.xjoyken.dev

When Cloudflare Access protects the hostname, create a service token and set:

    CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=... npm run smoke:public

The command prints HTTP and WebSocket timings and exits non-zero on failure.
"""

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

import httpx
from websockets.exceptions import WebSocketException
from websockets.sync.client import connect

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.smoke import access_headers, health_url, spa_url, websocket_url  # noqa: E402


def _receive_json(socket: Any, timeout: float) -> dict[str, Any]:
    payload = json.loads(socket.recv(timeout=timeout))
    if not isinstance(payload, dict):
        raise RuntimeError("server sent a non-object WebSocket event")
    return payload


def check_health(client: httpx.Client, base_url: str) -> None:
    started = time.perf_counter()
    response = client.get(health_url(base_url))
    elapsed_ms = (time.perf_counter() - started) * 1000

    if response.status_code != 200:
        raise RuntimeError(
            f"health returned HTTP {response.status_code}; "
            "if Cloudflare Access is enabled, set CF_ACCESS_CLIENT_ID/SECRET"
        )
    try:
        body = response.json()
    except ValueError as exc:
        raise RuntimeError("health returned non-JSON content") from exc
    if body.get("status") != "ok":
        raise RuntimeError(f"health reported {body!r}")

    print(
        f"health: ok version={body.get('version', '?')} "
        f"http_ms={elapsed_ms:.0f} url={health_url(base_url)}"
    )


def check_spa(client: httpx.Client, base_url: str) -> None:
    url = spa_url(base_url)
    started = time.perf_counter()
    response = client.get(url)
    elapsed_ms = (time.perf_counter() - started) * 1000
    content_type = response.headers.get("content-type", "")

    if response.status_code != 200 or "text/html" not in content_type:
        raise RuntimeError(
            f"spa root returned HTTP {response.status_code} "
            f"({content_type or 'no content type'}); check the Caddy web root"
        )

    print(f"spa: ok http_ms={elapsed_ms:.0f} url={url}")


def check_websocket(base_url: str, headers: dict[str, str], timeout: float) -> None:
    url = websocket_url(base_url)
    started = time.perf_counter()
    with connect(url, additional_headers=headers, open_timeout=timeout) as socket:
        socket.send(json.dumps({"type": "session.start"}))
        event = _receive_json(socket, timeout)
        if event.get("type") != "session.started":
            raise RuntimeError(f"expected session.started, got {event.get('type')!r}")

        session_id = event.get("sessionId")
        socket.send(json.dumps({"type": "session.stop"}))
        while True:
            event = _receive_json(socket, timeout)
            if event.get("type") == "session.paused":
                break

    elapsed_ms = (time.perf_counter() - started) * 1000
    print(f"websocket: ok session={session_id} round_trip_ms={elapsed_ms:.0f} url={url}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Smoke-test a public Sotto deployment.")
    parser.add_argument(
        "--base-url",
        default="https://sotto.xjoyken.dev",
        help="Public HTTPS origin (default: %(default)s)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=15.0,
        help="HTTP/WebSocket timeout in seconds (default: %(default)s)",
    )
    args = parser.parse_args()

    try:
        headers = access_headers(
            os.environ.get("CF_ACCESS_CLIENT_ID"),
            os.environ.get("CF_ACCESS_CLIENT_SECRET"),
        )
        with httpx.Client(
            headers=headers,
            timeout=args.timeout,
            follow_redirects=False,
        ) as client:
            check_health(client, args.base_url)
            check_spa(client, args.base_url)
        check_websocket(args.base_url, headers, args.timeout)
    except (RuntimeError, ValueError, OSError, TimeoutError, WebSocketException) as exc:
        print(f"smoke failed: {exc}", file=sys.stderr)
        return 1
    except httpx.HTTPError as exc:
        print(f"smoke failed: HTTP error: {exc}", file=sys.stderr)
        return 1

    print("smoke: all checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
