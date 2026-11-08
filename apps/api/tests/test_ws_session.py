"""Session lifecycle through the real WebSocket endpoint."""

import time
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.events import (
    ErrorEvent,
    ServerEvent,
    SessionEndedEvent,
    SessionStartedEvent,
    server_event_adapter,
)
from app.main import create_app
from app.sessions import SessionManager


class FakeClock:
    def __init__(self, now: datetime | None = None) -> None:
        self._now = now or datetime(2026, 1, 1, 10, 0, tzinfo=UTC)

    def now(self) -> datetime:
        return self._now

    def advance(self, delta: timedelta) -> None:
        self._now += delta


def receive_event(socket: WebSocketTestSession) -> ServerEvent:
    return server_event_adapter.validate_python(socket.receive_json())


def test_session_start_returns_unique_id_and_iso_started_at() -> None:
    clock = FakeClock()
    app = create_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start", "context": "Тема занятия"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)
            assert started.started_at == clock.now()
            stored = app.state.session_manager.get(started.session_id)
            assert stored is not None
            assert stored.context == "Тема занятия"
        with client.websocket_connect("/ws") as second_socket:
            second_socket.send_json({"type": "session.start"})
            second_started = receive_event(second_socket)

    assert isinstance(second_started, SessionStartedEvent)
    assert started.session_id
    assert started.session_id != second_started.session_id


def test_session_stop_returns_duration_and_clears_session() -> None:
    clock = FakeClock()
    app = create_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        clock.advance(timedelta(milliseconds=1500))
        socket.send_json({"type": "session.stop"})
        ended = receive_event(socket)

        assert isinstance(ended, SessionEndedEvent)
        assert ended.session_id == started.session_id
        assert ended.duration_ms == 1500
        assert app.state.session_manager.get(started.session_id) is None

        socket.send_json({"type": "session.stop"})
        error = receive_event(socket)
        assert isinstance(error, ErrorEvent)
        assert error.code == "invalid_event"
        assert error.recoverable is True

        socket.send_json({"type": "session.start"})
        restarted = receive_event(socket)
        assert isinstance(restarted, SessionStartedEvent)
        assert restarted.session_id != started.session_id


def test_invalid_json_unknown_type_and_oversized_context_keep_connection_open() -> None:
    clock = FakeClock()
    app = create_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_text("{not json")
        malformed = receive_event(socket)
        assert isinstance(malformed, ErrorEvent)
        assert malformed.code == "invalid_event"
        assert malformed.recoverable is True

        socket.send_json({"type": "unknown.event"})
        unknown = receive_event(socket)
        assert isinstance(unknown, ErrorEvent)
        assert unknown.code == "invalid_event"
        assert unknown.recoverable is True

        socket.send_json({"type": "session.start", "context": "x" * 4001})
        too_long = receive_event(socket)
        assert isinstance(too_long, ErrorEvent)
        assert too_long.code == "invalid_event"
        assert too_long.recoverable is True
        assert "4000" in too_long.message

        socket.send_json({"type": "session.start", "context": "x" * 4000})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        stored = app.state.session_manager.get(started.session_id)
        assert stored is not None
        assert stored.context is not None
        assert len(stored.context) == 4000


def test_client_events_before_start_return_error_without_closing_connection() -> None:
    app = create_app(clock=FakeClock(), sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        for event in ({"type": "session.stop"}, {"type": "answer.request", "question": "?"}):
            socket.send_json(event)
            error = receive_event(socket)
            assert isinstance(error, ErrorEvent)
            assert error.code == "invalid_event"
            assert error.recoverable is True

        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        socket.send_json({"type": "session.start"})
        duplicate = receive_event(socket)
        assert isinstance(duplicate, ErrorEvent)
        assert duplicate.code == "invalid_event"


def test_disconnect_removes_session() -> None:
    app = create_app(clock=FakeClock(), sweeper_interval_seconds=None)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)
            assert app.state.session_manager.get(started.session_id) is not None

        deadline = time.monotonic() + 1.0
        while (
            app.state.session_manager.get(started.session_id) is not None
            and time.monotonic() < deadline
        ):
            time.sleep(0.01)

        assert app.state.session_manager.get(started.session_id) is None


def test_session_limit_ends_session_after_four_hours() -> None:
    clock = FakeClock()
    app = create_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        clock.advance(timedelta(hours=4))
        socket.send_json({"type": "session.stop"})

        limit_error = receive_event(socket)
        assert isinstance(limit_error, ErrorEvent)
        assert limit_error.code == "session_limit"
        assert limit_error.recoverable is False

        ended = receive_event(socket)
        assert isinstance(ended, SessionEndedEvent)
        assert ended.session_id == started.session_id
        assert ended.duration_ms == 4 * 60 * 60 * 1000
        assert app.state.session_manager.get(started.session_id) is None

        socket.send_json({"type": "session.start"})
        restarted = receive_event(socket)
        assert isinstance(restarted, SessionStartedEvent)


def test_sweeper_removes_sessions_idle_for_two_hours() -> None:
    clock = FakeClock()
    manager = SessionManager(clock=clock)
    session = manager.start("Тема занятия")

    clock.advance(timedelta(hours=2) - timedelta(milliseconds=1))
    assert manager.sweep_idle() == []
    assert manager.get(session.session_id) is not None

    clock.advance(timedelta(milliseconds=1))
    assert manager.sweep_idle() == [session.session_id]
    assert manager.get(session.session_id) is None


def test_sweeper_keeps_session_active_with_recent_activity() -> None:
    clock = FakeClock()
    manager = SessionManager(clock=clock)
    session = manager.start("Тема занятия")

    clock.advance(timedelta(hours=1))
    manager.touch(session.session_id)
    clock.advance(timedelta(hours=1))
    assert manager.sweep_idle() == []
    assert manager.get(session.session_id) is not None

    clock.advance(timedelta(hours=1))
    assert manager.sweep_idle() == [session.session_id]


def test_background_sweeper_removes_idle_session_and_connection_stays_open() -> None:
    clock = FakeClock()
    app = create_app(clock=clock, sweeper_interval_seconds=0.01)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        clock.advance(timedelta(hours=2))
        deadline = time.monotonic() + 2.0
        while (
            app.state.session_manager.get(started.session_id) is not None
            and time.monotonic() < deadline
        ):
            time.sleep(0.01)

        assert app.state.session_manager.get(started.session_id) is None

        socket.send_json({"type": "session.stop"})
        error = receive_event(socket)
        assert isinstance(error, ErrorEvent)
        assert error.code == "invalid_event"


def test_audio_frame_after_four_hours_ends_the_session_without_a_json_event() -> None:
    clock = FakeClock()
    app = create_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        clock.advance(timedelta(hours=4))
        socket.send_bytes(b"\x00\x00")

        limit_error = receive_event(socket)
        assert isinstance(limit_error, ErrorEvent)
        assert limit_error.code == "session_limit"
        assert limit_error.recoverable is False

        ended = receive_event(socket)
        assert isinstance(ended, SessionEndedEvent)
        assert ended.session_id == started.session_id
        assert ended.duration_ms == 4 * 60 * 60 * 1000
        assert app.state.session_manager.get(started.session_id) is None


def test_websocket_rejects_origins_outside_the_allow_list() -> None:
    app = create_app(
        settings=Settings(allowed_origins="http://localhost:5173"),
        clock=FakeClock(),
        sweeper_interval_seconds=None,
    )

    with (
        TestClient(app) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect("/ws", headers={"origin": "https://evil.example"}),
    ):
        pass


def test_websocket_accepts_a_configured_origin() -> None:
    app = create_app(
        settings=Settings(allowed_origins="http://localhost:5173"),
        clock=FakeClock(),
        sweeper_interval_seconds=None,
    )

    with (
        TestClient(app) as client,
        client.websocket_connect("/ws", headers={"origin": "http://localhost:5173"}) as socket,
    ):
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)

    assert isinstance(started, SessionStartedEvent)


def test_health_allows_the_configured_cors_origin() -> None:
    app = create_app(
        settings=Settings(allowed_origins="http://localhost:5173"),
        clock=FakeClock(),
        sweeper_interval_seconds=None,
    )

    with TestClient(app) as client:
        response = client.get("/api/health", headers={"origin": "http://localhost:5173"})

    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
