from dataclasses import replace

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocket, WebSocketDisconnect

from app.auth import CurrentUserProvider
from app.events import ErrorEvent, ServerEvent, SessionStartedEvent, server_event_adapter
from app.main import create_app
from app.users import SQLiteUserStore, User
from tests.support import TEST_USER

USER_A = replace(TEST_USER, id="user-a", email="a@example.com", name="User A")
USER_B = replace(TEST_USER, id="user-b", email="b@example.com", name="User B")


class MutableUserProvider(CurrentUserProvider):
    def __init__(self, user: User | None) -> None:
        self.user = user

    def resolve_http(self, request: Request) -> User | None:
        return self.user

    def resolve_websocket(self, websocket: WebSocket) -> User | None:
        return self.user


def receive_event(socket: WebSocketTestSession) -> ServerEvent:
    return server_event_adapter.validate_python(socket.receive_json())


def start_session(client: TestClient) -> str:
    with client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        event = receive_event(socket)
        assert isinstance(event, SessionStartedEvent)
        return event.session_id


def _app(provider: MutableUserProvider) -> FastAPI:
    return create_app(
        current_user_provider=provider,
        user_store=SQLiteUserStore(":memory:"),
        sweeper_interval_seconds=None,
    )


def test_websocket_without_a_login_session_is_closed() -> None:
    app = create_app(
        user_store=SQLiteUserStore(":memory:"),
        sweeper_interval_seconds=None,
    )

    with (
        TestClient(app) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/ws") as socket,
    ):
        socket.receive_json()


def test_materials_without_a_login_session_are_rejected() -> None:
    app = create_app(
        user_store=SQLiteUserStore(":memory:"),
        sweeper_interval_seconds=None,
    )

    with TestClient(app) as client:
        response = client.get(
            "/api/materials",
            headers={"X-Session-Id": "some-session"},
        )

    assert response.status_code == 401


def test_owner_can_restore_their_lecture_after_reconnect() -> None:
    provider = MutableUserProvider(USER_A)
    app = _app(provider)

    with TestClient(app) as client:
        session_id = start_session(client)
        with client.websocket_connect("/ws") as socket:
            socket.send_json(
                {"type": "session.restore", "sessionId": session_id}
            )
            event = receive_event(socket)

    assert isinstance(event, SessionStartedEvent)
    assert event.restored is True
    assert event.session_id == session_id


def test_another_user_cannot_restore_the_lecture() -> None:
    provider = MutableUserProvider(USER_A)
    app = _app(provider)

    with TestClient(app) as client:
        session_id = start_session(client)
        provider.user = USER_B
        with client.websocket_connect("/ws") as socket:
            socket.send_json(
                {"type": "session.restore", "sessionId": session_id}
            )
            event = receive_event(socket)

    assert isinstance(event, ErrorEvent)
    assert event.code == "session_not_found"


def test_another_user_cannot_read_lecture_materials() -> None:
    provider = MutableUserProvider(USER_A)
    app = _app(provider)

    with TestClient(app) as client:
        session_id = start_session(client)
        upload = client.post(
            "/api/materials",
            headers={
                "X-Session-Id": session_id,
                "X-Filename": "notes.txt",
            },
            content=b"hello",
        )
        assert upload.status_code == 200

        provider.user = USER_B
        forbidden = client.get(
            "/api/materials",
            headers={"X-Session-Id": session_id},
        )
        assert forbidden.status_code == 404

        provider.user = USER_A
        allowed = client.get(
            "/api/materials",
            headers={"X-Session-Id": session_id},
        )
        assert allowed.status_code == 200
        assert allowed.json()["files"][0]["name"] == "notes.txt"
