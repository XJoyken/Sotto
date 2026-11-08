"""FastAPI application factory."""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ValidationError

from app import __version__
from app.events import (
    MAX_CONTEXT_CHARS,
    AnswerRequestEvent,
    ClientEvent,
    ErrorCode,
    ErrorEvent,
    ServerEvent,
    SessionEndedEvent,
    SessionStartedEvent,
    SessionStartEvent,
    SessionStopEvent,
    client_event_adapter,
)
from app.sessions import Clock, SessionLimits, SessionManager, SystemClock


class HealthResponse(BaseModel):
    status: str
    version: str


def create_app(
    *,
    clock: Clock | None = None,
    limits: SessionLimits | None = None,
    sweeper_interval_seconds: float | None = 60.0,
) -> FastAPI:
    resolved_clock = clock if clock is not None else SystemClock()
    session_manager = SessionManager(clock=resolved_clock, limits=limits)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        sweeper: asyncio.Task[None] | None = None
        if sweeper_interval_seconds is not None:
            sweeper = asyncio.create_task(
                _sweep_sessions(session_manager, sweeper_interval_seconds)
            )
        try:
            yield
        finally:
            if sweeper is not None:
                sweeper.cancel()
                with suppress(asyncio.CancelledError):
                    await sweeper

    app = FastAPI(title="Sotto API", version=__version__, lifespan=lifespan)
    app.state.session_manager = session_manager
    app.state.clock = resolved_clock

    @app.get("/api/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        return HealthResponse(status="ok", version=__version__)

    @app.websocket("/ws")
    async def websocket_endpoint(websocket: WebSocket) -> None:
        await websocket.accept()
        session_id: str | None = None
        try:
            while True:
                message = await websocket.receive()
                if message["type"] == "websocket.disconnect":
                    break

                raw_text = message.get("text")
                if raw_text is None:
                    await _send_event(
                        websocket,
                        _error(
                            code="invalid_audio",
                            message="Аудио в этой версии ещё не поддерживается.",
                            recoverable=True,
                        ),
                    )
                    continue

                try:
                    event = _decode_client_event(raw_text)
                except json.JSONDecodeError:
                    await _send_event(
                        websocket,
                        _error(
                            code="invalid_event",
                            message="Не удалось разобрать JSON.",
                            recoverable=True,
                        ),
                    )
                    continue
                except ValidationError as exc:
                    await _send_event(websocket, _validation_error_event(exc))
                    continue

                if session_id is not None:
                    session = session_manager.get(session_id)
                    if session is None:
                        session_id = None
                    elif session_manager.is_over_duration_limit(session):
                        ended = session_manager.end(session_id)
                        session_id = None
                        await _send_event(
                            websocket,
                            _error(
                                code="session_limit",
                                message="Максимальная длительность сессии — 4 часа.",
                                recoverable=False,
                            ),
                        )
                        if ended is not None:
                            await _send_event(
                                websocket,
                                SessionEndedEvent(
                                    type="session.ended",
                                    session_id=ended.session.session_id,
                                    duration_ms=ended.duration_ms,
                                ),
                            )
                        continue

                if isinstance(event, SessionStartEvent):
                    if session_id is not None:
                        await _send_event(
                            websocket,
                            _error(
                                code="invalid_event",
                                message="Сессия уже начата.",
                                recoverable=True,
                            ),
                        )
                        continue
                    session = session_manager.start(event.context)
                    session_id = session.session_id
                    await _send_event(
                        websocket,
                        SessionStartedEvent(
                            type="session.started",
                            session_id=session.session_id,
                            started_at=session.started_at,
                        ),
                    )
                elif isinstance(event, SessionStopEvent):
                    ended = session_manager.end(session_id) if session_id is not None else None
                    session_id = None
                    if ended is None:
                        await _send_event(websocket, _not_started_error())
                        continue
                    await _send_event(
                        websocket,
                        SessionEndedEvent(
                            type="session.ended",
                            session_id=ended.session.session_id,
                            duration_ms=ended.duration_ms,
                        ),
                    )
                elif isinstance(event, AnswerRequestEvent):
                    if session_id is None:
                        await _send_event(websocket, _not_started_error())
                    else:
                        session_manager.touch(session_id)
                        await _send_event(
                            websocket,
                            _error(
                                code="llm_failed",
                                message="Ответы на вопросы появятся в следующем обновлении.",
                                recoverable=True,
                            ),
                        )
        except WebSocketDisconnect:
            pass
        finally:
            if session_id is not None:
                session_manager.end(session_id)

    return app


async def _sweep_sessions(manager: SessionManager, interval_seconds: float) -> None:
    while True:
        await asyncio.sleep(interval_seconds)
        manager.sweep_idle()


def _decode_client_event(raw_text: str) -> ClientEvent:
    payload: object = json.loads(raw_text)
    return client_event_adapter.validate_python(payload)


def _validation_error_event(exc: ValidationError) -> ErrorEvent:
    for error in exc.errors():
        if error["type"] == "string_too_long" and "context" in error["loc"]:
            return _error(
                code="invalid_event",
                message=f"Контекст лекции не должен превышать {MAX_CONTEXT_CHARS} символов.",
                recoverable=True,
            )
    return _error(
        code="invalid_event",
        message="Некорректное событие.",
        recoverable=True,
    )


def _error(*, code: ErrorCode, message: str, recoverable: bool) -> ErrorEvent:
    return ErrorEvent(
        type="error",
        code=code,
        message=message,
        recoverable=recoverable,
    )


def _not_started_error() -> ErrorEvent:
    return _error(
        code="invalid_event",
        message="Сначала начните сессию.",
        recoverable=True,
    )


async def _send_event(websocket: WebSocket, event: ServerEvent) -> None:
    await websocket.send_json(event.model_dump(mode="json"))


app = create_app()
