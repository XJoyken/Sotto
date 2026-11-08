"""Answer history through the WebSocket session contract."""

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from app.events import (
    AnswerDoneEvent,
    AnswerHistoryEvent,
    AnswerStartedEvent,
    ErrorEvent,
    ServerEvent,
    SessionEndedEvent,
    SessionStartedEvent,
    server_event_adapter,
)
from app.llm import FakeLLM, LLMUnavailable
from app.main import create_app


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


def receive_until_error(socket: WebSocketTestSession) -> list[ServerEvent]:
    events: list[ServerEvent] = []
    while True:
        event = receive_event(socket)
        events.append(event)
        if isinstance(event, ErrorEvent):
            return events


def test_completed_answer_is_replayed_on_restore() -> None:
    clock = FakeClock()
    llm = FakeLLM(
        deltas=(
            "НЕТ ДАННЫХ ЛЕКЦИИ: ",
            "Производная показывает скорость изменения функции.",
        )
    )
    app = create_app(clock=clock, sweeper_interval_seconds=None, llm_provider=llm)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)

            clock.advance(timedelta(minutes=5))
            socket.send_json(
                {"type": "answer.request", "question": "Что такое производная?"}
            )
            answer_events = receive_until_answer_done(socket)

        answer_started = answer_events[0]
        assert isinstance(answer_started, AnswerStartedEvent)

        with client.websocket_connect("/ws") as socket:
            socket.send_json(
                {"type": "session.restore", "sessionId": started.session_id}
            )
            restored = receive_event(socket)
            assert isinstance(restored, SessionStartedEvent)
            assert restored.restored is True

            history = receive_event(socket)
            assert isinstance(history, AnswerHistoryEvent)
            assert len(history.answers) == 1
            record = history.answers[0]
            assert record.answer_id == answer_started.answer_id
            assert record.question == "Что такое производная?"
            assert record.status == "done"
            assert record.text == (
                "НЕТ ДАННЫХ ЛЕКЦИИ: "
                "Производная показывает скорость изменения функции."
            )
            assert record.error is None
            assert record.created_at == clock.now()


def test_failed_answer_is_replayed_with_its_error_text() -> None:
    clock = FakeClock()
    llm = FakeLLM(error=LLMUnavailable("provider is down"))
    app = create_app(clock=clock, sweeper_interval_seconds=None, llm_provider=llm)

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)

            clock.advance(timedelta(minutes=2))
            socket.send_json(
                {"type": "answer.request", "question": "Что такое предел?"}
            )
            answer_events = receive_until_error(socket)

        answer_started = answer_events[0]
        assert isinstance(answer_started, AnswerStartedEvent)
        failure = answer_events[-1]
        assert isinstance(failure, ErrorEvent)
        assert failure.code == "llm_failed"

        with client.websocket_connect("/ws") as socket:
            socket.send_json(
                {"type": "session.restore", "sessionId": started.session_id}
            )
            restored = receive_event(socket)
            assert isinstance(restored, SessionStartedEvent)

            history = receive_event(socket)
            assert isinstance(history, AnswerHistoryEvent)
            assert len(history.answers) == 1
            record = history.answers[0]
            assert record.answer_id == answer_started.answer_id
            assert record.question == "Что такое предел?"
            assert record.status == "error"
            assert record.text is None
            assert record.error == "Не удалось получить ответ. Попробуйте ещё раз."
            assert record.created_at == clock.now()


def test_interrupted_answer_is_not_saved() -> None:
    llm = FakeLLM(delay_seconds=5.0)
    app = create_app(
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client:
        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.start"})
            started = receive_event(socket)
            assert isinstance(started, SessionStartedEvent)

            socket.send_json({"type": "answer.request", "question": "Долгий вопрос"})
            answer_started = receive_event(socket)
            assert isinstance(answer_started, AnswerStartedEvent)

        with client.websocket_connect("/ws") as socket:
            socket.send_json(
                {"type": "session.restore", "sessionId": started.session_id}
            )
            restored = receive_event(socket)
            assert isinstance(restored, SessionStartedEvent)

            history = receive_event(socket)
            assert isinstance(history, AnswerHistoryEvent)
            assert history.answers == []


def test_reset_clears_the_answer_history() -> None:
    llm = FakeLLM()
    app = create_app(
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        llm_provider=llm,
    )

    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        socket.send_json({"type": "answer.request", "question": "Первый вопрос"})
        receive_until_answer_done(socket)

        socket.send_json({"type": "session.reset"})
        ended = receive_event(socket)
        assert isinstance(ended, SessionEndedEvent)
        assert ended.session_id == started.session_id

        fresh = receive_event(socket)
        assert isinstance(fresh, SessionStartedEvent)
        assert fresh.session_id != started.session_id

        socket.send_json({"type": "session.restore", "sessionId": fresh.session_id})
        restored = receive_event(socket)
        assert isinstance(restored, SessionStartedEvent)
        assert restored.restored is True

        history = receive_event(socket)
        assert isinstance(history, AnswerHistoryEvent)
        assert history.answers == []
