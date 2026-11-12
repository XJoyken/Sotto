"""Session lifecycle through the real WebSocket endpoint."""

import time
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.events import (
    AnswerDoneEvent,
    AnswerHistoryEvent,
    AnswerStartedEvent,
    ErrorEvent,
    ServerEvent,
    SessionEndedEvent,
    SessionPausedEvent,
    SessionStartedEvent,
    TranscriptFinalEvent,
    server_event_adapter,
)
from app.llm import FakeLLM
from app.sessions import SessionManager
from app.transcript import TranscriptLine
from tests.support import TEST_USER_ID, create_test_app


class FakeClock:
    def __init__(self, now: datetime | None = None) -> None:
        self._now = now or datetime(2026, 1, 1, 10, 0, tzinfo=UTC)

    def now(self) -> datetime:
        return self._now

    def advance(self, delta: timedelta) -> None:
        self._now += delta


def receive_event(socket: WebSocketTestSession) -> ServerEvent:
    return server_event_adapter.validate_python(socket.receive_json())


def receive_until_answer_done(socket: WebSocketTestSession) -> list[ServerEvent]:
    events: list[ServerEvent] = []
    while True:
        event = receive_event(socket)
        events.append(event)
        if isinstance(event, AnswerDoneEvent):
            return events


def test_session_start_returns_unique_id_and_iso_started_at() -> None:
    clock = FakeClock()
    app = create_test_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start", "context": "Тема занятия"})
            payload = socket.receive_json()
            started = server_event_adapter.validate_python(payload)
            assert isinstance(started, SessionStartedEvent)
            assert started.started_at == clock.now()
            assert started.context == "Тема занятия"
            assert started.restored is False
            assert payload["restored"] is False
            assert payload["context"] == "Тема занятия"
            stored = app.state.session_manager.get(started.session_id)
            assert stored is not None
            assert stored.context == "Тема занятия"
        with client.websocket_connect("/ws") as second_socket:
            second_socket.send_json({"type": "session.start"})
            second_payload = second_socket.receive_json()
            second_started = server_event_adapter.validate_python(second_payload)

    assert isinstance(second_started, SessionStartedEvent)
    assert second_started.context is None
    assert second_payload["context"] is None
    assert second_payload["restored"] is False
    assert started.session_id
    assert started.session_id != second_started.session_id


def test_session_stop_pauses_recording_and_keeps_the_session() -> None:
    clock = FakeClock()
    llm = FakeLLM()
    app = create_test_app(
        clock=clock,
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        stored = app.state.session_manager.get(started.session_id)
        assert stored is not None
        stored.transcript.add_final(
            TranscriptLine(
                segment_id="segment-1",
                text="Фраза на паузе.",
                start_ms=0,
                end_ms=1_000,
            )
        )

        clock.advance(timedelta(milliseconds=1500))
        socket.send_json({"type": "session.stop"})
        paused = receive_event(socket)

        assert isinstance(paused, SessionPausedEvent)
        assert paused.session_id == started.session_id
        assert stored.last_activity_at == clock.now()

        socket.send_json({"type": "answer.request"})
        answer_events = receive_until_answer_done(socket)
        answer_started = answer_events[0]
        assert isinstance(answer_started, AnswerStartedEvent)
        assert answer_started.question == "Фраза на паузе."

        socket.send_json({"type": "session.start"})
        duplicate = receive_event(socket)
        assert isinstance(duplicate, ErrorEvent)
        assert duplicate.code == "invalid_event"

    assert llm.calls[0].question == "Фраза на паузе."
    assert "[0:00] Фраза на паузе." in llm.calls[0].transcript_excerpt


def test_answer_request_without_a_question_uses_the_last_two_transcript_sentences() -> None:
    clock = FakeClock()
    llm = FakeLLM()
    app = create_test_app(
        clock=clock,
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        stored = app.state.session_manager.get(started.session_id)
        assert stored is not None
        stored.transcript.add_final(
            TranscriptLine(
                segment_id="segment-1",
                text="Первый вывод. Второй вывод.",
                start_ms=0,
                end_ms=1_000,
            )
        )
        stored.transcript.add_final(
            TranscriptLine(
                segment_id="segment-2",
                text="Третий вывод.",
                start_ms=2_000,
                end_ms=3_000,
            )
        )

        socket.send_json({"type": "answer.request"})
        answer_events = receive_until_answer_done(socket)

    answer_started = answer_events[0]
    assert isinstance(answer_started, AnswerStartedEvent)
    assert answer_started.question == "Второй вывод. Третий вывод."
    assert llm.calls[0].question == "Второй вывод. Третий вывод."


def test_disconnect_keeps_the_session_and_restore_returns_its_transcript() -> None:
    clock = FakeClock()
    llm = FakeLLM()
    app = create_test_app(
        clock=clock,
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start", "context": "Тема занятия"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)
            stored = app.state.session_manager.get(started.session_id)
            assert stored is not None
            stored.transcript.add_final(
                TranscriptLine(
                    segment_id="segment-1",
                    text="Последняя фраза лекции.",
                    start_ms=1_000,
                    end_ms=2_000,
                )
            )
            upload = client.post(
                "/api/materials",
                headers={
                    "X-Session-Id": started.session_id,
                    "X-Filename": quote("конспект.txt"),
                },
                content="Материал лекции".encode(),
            )
            assert upload.status_code == 200

        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.restore", "sessionId": started.session_id})
            restored = receive_event(socket)

            assert isinstance(restored, SessionStartedEvent)
            assert restored.session_id == started.session_id
            assert restored.started_at == started.started_at
            assert restored.context == "Тема занятия"
            assert restored.restored is True

            history = receive_event(socket)
            assert isinstance(history, AnswerHistoryEvent)
            assert history.answers == []

            replayed = receive_event(socket)
            assert isinstance(replayed, TranscriptFinalEvent)
            assert replayed.segment_id == "segment-1"
            assert replayed.text == "Последняя фраза лекции."
            assert replayed.replay is True

            socket.send_json({"type": "answer.request"})
            answer_events = receive_until_answer_done(socket)

            listed = client.get(
                "/api/materials",
                headers={"X-Session-Id": started.session_id},
            )
            assert listed.status_code == 200
            assert [file["name"] for file in listed.json()["files"]] == ["конспект.txt"]

    answer_started = answer_events[0]
    assert isinstance(answer_started, AnswerStartedEvent)
    assert answer_started.question == "Последняя фраза лекции."
    assert isinstance(answer_events[-1], AnswerDoneEvent)
    assert llm.calls[0].question == "Последняя фраза лекции."
    assert "[0:01] Последняя фраза лекции." in llm.calls[0].transcript_excerpt
    stored = app.state.session_manager.get(started.session_id)
    assert stored is not None


def test_context_update_is_stored_and_used_in_answers() -> None:
    clock = FakeClock()
    llm = FakeLLM()
    app = create_test_app(
        clock=clock,
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        stored = app.state.session_manager.get(started.session_id)
        assert stored is not None

        clock.advance(timedelta(minutes=5))
        socket.send_json({"type": "session.context", "context": "Тема: пределы функций"})

        socket.send_json({"type": "answer.request", "question": "Что такое предел?"})
        answer_events = receive_until_answer_done(socket)

        assert stored.context == "Тема: пределы функций"
        assert stored.last_activity_at == clock.now()

    assert isinstance(answer_events[0], AnswerStartedEvent)
    assert llm.calls[0].lecture_context == "Тема: пределы функций"


def test_context_update_survives_restore() -> None:
    clock = FakeClock()
    app = create_test_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)

            socket.send_json({"type": "session.context", "context": "Новая тема"})
            socket.send_json({"type": "session.stop"})
            paused = receive_event(socket)
            assert isinstance(paused, SessionPausedEvent)

        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.restore", "sessionId": started.session_id})
            restored = receive_event(socket)

    assert isinstance(restored, SessionStartedEvent)
    assert restored.session_id == started.session_id
    assert restored.context == "Новая тема"
    assert restored.restored is True


def test_context_update_without_a_session_returns_session_not_found() -> None:
    app = create_test_app(clock=FakeClock(), sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.context", "context": "Тема до старта"})
        error = receive_event(socket)

        assert isinstance(error, ErrorEvent)
        assert error.code == "session_not_found"
        assert error.recoverable is True

        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)


def test_pause_does_not_cancel_an_in_flight_answer() -> None:
    llm = FakeLLM(delay_seconds=5.0)
    app = create_test_app(
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        socket.send_json({"type": "answer.request", "question": "Первый вопрос"})
        answer_started = receive_event(socket)
        assert isinstance(answer_started, AnswerStartedEvent)

        socket.send_json({"type": "session.stop"})
        paused = receive_event(socket)
        assert isinstance(paused, SessionPausedEvent)

        socket.send_json({"type": "answer.request", "question": "Второй вопрос"})
        follow_up = receive_event(socket)

    assert isinstance(follow_up, ErrorEvent)
    assert follow_up.code == "answer_in_progress"


def test_restore_does_not_cancel_an_in_flight_answer() -> None:
    llm = FakeLLM(delay_seconds=5.0)
    app = create_test_app(
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        socket.send_json({"type": "answer.request", "question": "Первый вопрос"})
        answer_started = receive_event(socket)
        assert isinstance(answer_started, AnswerStartedEvent)

        socket.send_json({"type": "session.restore", "sessionId": started.session_id})
        restored = receive_event(socket)
        assert isinstance(restored, SessionStartedEvent)
        assert restored.restored is True

        history = receive_event(socket)
        assert isinstance(history, AnswerHistoryEvent)

        socket.send_json({"type": "answer.request", "question": "Второй вопрос"})
        follow_up = receive_event(socket)

    assert isinstance(follow_up, ErrorEvent)
    assert follow_up.code == "answer_in_progress"


def test_restore_of_an_unknown_session_returns_a_recoverable_error() -> None:
    app = create_test_app(clock=FakeClock(), sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.restore", "sessionId": "missing"})
        error = receive_event(socket)

        assert isinstance(error, ErrorEvent)
        assert error.code == "session_not_found"
        assert error.recoverable is True

        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        assert started.restored is False


def test_restore_of_an_expired_by_duration_session_ends_it() -> None:
    clock = FakeClock()
    app = create_test_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)

        clock.advance(timedelta(hours=4))

        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.restore", "sessionId": started.session_id})

            limit_error = receive_event(socket)
            assert isinstance(limit_error, ErrorEvent)
            assert limit_error.code == "session_limit"
            assert limit_error.recoverable is False

            ended = receive_event(socket)
            assert isinstance(ended, SessionEndedEvent)
            assert ended.session_id == started.session_id
            assert ended.duration_ms == 4 * 60 * 60 * 1000

    assert app.state.session_manager.get(started.session_id) is None


def test_reset_ends_the_current_session_and_starts_a_new_one() -> None:
    clock = FakeClock()
    app = create_test_app(clock=clock, sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start", "context": "Старая тема"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        stored = app.state.session_manager.get(started.session_id)
        assert stored is not None
        stored.transcript.add_final(
            TranscriptLine(
                segment_id="segment-old",
                text="Старая фраза.",
                start_ms=0,
                end_ms=1_000,
            )
        )
        upload = client.post(
            "/api/materials",
            headers={
                "X-Session-Id": started.session_id,
                "X-Filename": quote("старые.txt"),
            },
            content="Старый материал".encode(),
        )
        assert upload.status_code == 200

        clock.advance(timedelta(minutes=30))
        socket.send_json({"type": "session.reset"})

        ended = receive_event(socket)
        assert isinstance(ended, SessionEndedEvent)
        assert ended.session_id == started.session_id

        fresh = receive_event(socket)
        assert isinstance(fresh, SessionStartedEvent)
        assert fresh.session_id != started.session_id
        assert fresh.restored is False
        assert fresh.context is None

    assert app.state.session_manager.get(started.session_id) is None
    new_session = app.state.session_manager.get(fresh.session_id)
    assert new_session is not None
    assert new_session.transcript.final_lines == ()
    assert new_session.materials.files == ()


def test_invalid_json_unknown_type_and_oversized_context_keep_connection_open() -> None:
    clock = FakeClock()
    app = create_test_app(clock=clock, sweeper_interval_seconds=None)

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

        socket.send_json({"type": "session.context", "context": "x" * 4001})
        update_too_long = receive_event(socket)
        assert isinstance(update_too_long, ErrorEvent)
        assert update_too_long.code == "invalid_event"
        assert update_too_long.recoverable is True
        assert "4000" in update_too_long.message

        socket.send_json({"type": "session.start", "context": "x" * 4000})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        stored = app.state.session_manager.get(started.session_id)
        assert stored is not None
        assert stored.context is not None
        assert len(stored.context) == 4000


def test_client_events_before_start_return_error_without_closing_connection() -> None:
    app = create_test_app(clock=FakeClock(), sweeper_interval_seconds=None)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        for event in (
            {"type": "session.stop"},
            {"type": "session.reset"},
            {"type": "session.restore", "sessionId": "missing"},
            {"type": "session.context", "context": "Тема"},
            {"type": "answer.request", "question": "?"},
        ):
            socket.send_json(event)
            error = receive_event(socket)
            assert isinstance(error, ErrorEvent)
            assert error.code in {"invalid_event", "session_not_found"}
            assert error.recoverable is True

        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        socket.send_json({"type": "session.start"})
        duplicate = receive_event(socket)
        assert isinstance(duplicate, ErrorEvent)
        assert duplicate.code == "invalid_event"


def test_session_limit_ends_session_after_four_hours() -> None:
    clock = FakeClock()
    app = create_test_app(clock=clock, sweeper_interval_seconds=None)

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


def test_sweeper_removes_sessions_idle_for_one_hour() -> None:
    clock = FakeClock()
    manager = SessionManager(clock=clock)
    session = manager.start("Тема занятия", TEST_USER_ID)

    clock.advance(timedelta(hours=1) - timedelta(milliseconds=1))
    assert manager.sweep_idle() == []
    assert manager.get(session.session_id) is not None

    clock.advance(timedelta(milliseconds=1))
    assert manager.sweep_idle() == [session.session_id]
    assert manager.get(session.session_id) is None


def test_sweeper_keeps_session_active_with_recent_activity() -> None:
    clock = FakeClock()
    manager = SessionManager(clock=clock)
    session = manager.start("Тема занятия", TEST_USER_ID)

    clock.advance(timedelta(minutes=59))
    manager.touch(session.session_id)
    clock.advance(timedelta(minutes=59))
    assert manager.sweep_idle() == []
    assert manager.get(session.session_id) is not None

    clock.advance(timedelta(minutes=1))
    assert manager.sweep_idle() == [session.session_id]


def test_background_sweeper_removes_idle_session_and_connection_stays_open() -> None:
    clock = FakeClock()
    app = create_test_app(clock=clock, sweeper_interval_seconds=0.01)

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        clock.advance(timedelta(hours=1))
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
    app = create_test_app(clock=clock, sweeper_interval_seconds=None)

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
    app = create_test_app(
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
    app = create_test_app(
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


def test_default_origins_include_the_local_caddy_origin() -> None:
    origins = Settings().allowed_origins_list

    assert "http://127.0.0.1:8080" in origins
    assert "http://localhost:8080" in origins


def test_health_allows_the_configured_cors_origin() -> None:
    app = create_test_app(
        settings=Settings(allowed_origins="http://localhost:5173"),
        clock=FakeClock(),
        sweeper_interval_seconds=None,
    )

    with TestClient(app) as client:
        response = client.get("/api/health", headers={"origin": "http://localhost:5173"})

    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
