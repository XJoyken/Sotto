"""FastAPI application factory."""

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager, suppress
from time import perf_counter
from urllib.parse import quote, unquote
from uuid import uuid4

from fastapi import (
    FastAPI,
    Header,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ValidationError
from starlette.middleware.sessions import SessionMiddleware

from app import __version__
from app.answers import AnswerOutcome, AnswerRecord
from app.asr import ASRProvider
from app.audio import AudioConfig, SileroVAD
from app.auth import (
    CurrentUserProvider,
    GoogleOAuth,
    SessionCookieUserProvider,
    build_google_oauth,
    create_auth_router,
)
from app.config import Settings, build_asr_provider, build_llm_provider
from app.events import (
    MAX_CONTEXT_CHARS,
    AnswerDeltaEvent,
    AnswerDoneEvent,
    AnswerHistoryEvent,
    AnswerRecordPayload,
    AnswerRequestEvent,
    AnswerStartedEvent,
    ClientEvent,
    ErrorCode,
    ErrorEvent,
    ServerEvent,
    SessionContextEvent,
    SessionEndedEvent,
    SessionPausedEvent,
    SessionResetEvent,
    SessionRestoreEvent,
    SessionStartedEvent,
    SessionStartEvent,
    SessionStopEvent,
    TranscriptFinalEvent,
    client_event_adapter,
)
from app.gemini_llm import MATERIALS_PROMPT_HEADER
from app.llm import LLMImage, LLMProvider
from app.logging import configure_logging
from app.materials import MAX_FILE_BYTES, MaterialError, MaterialFile, MaterialKind
from app.pipeline import AudioPipeline, VADFactory
from app.previews import LibreOfficePreviewConverter, PreviewConverter
from app.sessions import Clock, Session, SessionLimits, SessionManager, SystemClock
from app.users import SQLiteUserStore, UserStore

MAX_AUDIO_FRAME_BYTES = 64 * 1024
LLM_FAILURE_MESSAGE = "Не удалось получить ответ. Попробуйте ещё раз."

logger = logging.getLogger(__name__)


class HealthResponse(BaseModel):
    status: str
    version: str


class MaterialFileResponse(BaseModel):
    id: str
    name: str
    size: int
    kind: MaterialKind
    mime: str
    chars: int
    has_preview: bool


class MaterialsResponseModel(BaseModel):
    files: list[MaterialFileResponse]


class EventSink:
    """Serializes outbound events from the receive loop and the audio pipeline."""

    def __init__(self, websocket: WebSocket) -> None:
        self._websocket = websocket
        self._lock = asyncio.Lock()

    async def send(self, event: ServerEvent) -> None:
        async with self._lock:
            await self._websocket.send_json(event.model_dump(mode="json"))


def create_app(
    *,
    settings: Settings | None = None,
    clock: Clock | None = None,
    limits: SessionLimits | None = None,
    sweeper_interval_seconds: float | None = 60.0,
    vad_factory: VADFactory | None = None,
    asr_provider: ASRProvider | None = None,
    llm_provider: LLMProvider | None = None,
    audio_config: AudioConfig | None = None,
    preview_converter: PreviewConverter | None = None,
    user_store: UserStore | None = None,
    current_user_provider: CurrentUserProvider | None = None,
    google_oauth: GoogleOAuth | None = None,
) -> FastAPI:
    resolved_settings = settings if settings is not None else Settings()
    configure_logging(resolved_settings.log_level)
    allowed_origins = resolved_settings.allowed_origins_list
    resolved_clock = clock if clock is not None else SystemClock()
    resolved_vad_factory: VADFactory = vad_factory if vad_factory is not None else SileroVAD
    resolved_asr = (
        asr_provider if asr_provider is not None else build_asr_provider(resolved_settings)
    )
    resolved_llm = (
        llm_provider if llm_provider is not None else build_llm_provider(resolved_settings)
    )
    resolved_audio_config = audio_config if audio_config is not None else AudioConfig()
    resolved_preview_converter = (
        preview_converter if preview_converter is not None else LibreOfficePreviewConverter()
    )
    resolved_user_store = (
        user_store if user_store is not None else SQLiteUserStore(resolved_settings.sqlite_path)
    )
    resolved_google_oauth = (
        google_oauth if google_oauth is not None else build_google_oauth(resolved_settings)
    )
    resolved_current_user = (
        current_user_provider
        if current_user_provider is not None
        else SessionCookieUserProvider(resolved_user_store)
    )
    session_secret = resolved_settings.session_secret.get_secret_value()
    if resolved_settings.session_cookie_secure and session_secret.startswith("sotto-dev-"):
        raise RuntimeError(
            "SESSION_SECRET must be set when SESSION_COOKIE_SECURE=true. "
            "Generate a long random value and put it in the environment."
        )
    session_manager = SessionManager(
        clock=resolved_clock,
        limits=limits,
        preview_converter=resolved_preview_converter,
    )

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
            await resolved_asr.aclose()
            await resolved_llm.aclose()
            resolved_user_store.close()

    app = FastAPI(title="Sotto API", version=__version__, lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(
        SessionMiddleware,
        secret_key=session_secret,
        session_cookie="sotto_session",
        max_age=resolved_settings.session_max_age_seconds,
        same_site="lax",
        https_only=resolved_settings.session_cookie_secure,
    )
    app.state.session_manager = session_manager
    app.state.clock = resolved_clock
    app.state.settings = resolved_settings
    app.state.audio_config = resolved_audio_config
    app.state.asr_provider = resolved_asr
    app.state.llm_provider = resolved_llm
    app.state.vad_factory = resolved_vad_factory
    app.state.preview_converter = resolved_preview_converter
    app.state.user_store = resolved_user_store
    app.state.current_user_provider = resolved_current_user
    app.state.google_oauth = resolved_google_oauth
    app.include_router(
        create_auth_router(
            settings=resolved_settings,
            users=resolved_user_store,
            current_user=resolved_current_user,
            google_oauth=resolved_google_oauth,
            clock=resolved_clock,
        )
    )

    @app.get("/api/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        return HealthResponse(status="ok", version=__version__)

    def require_session(request: Request, session_id: str | None) -> Session:
        user = resolved_current_user.resolve_http(request)
        if user is None:
            raise HTTPException(status_code=401, detail="Требуется вход.")
        if session_id is None:
            raise HTTPException(status_code=400, detail="Не указан X-Session-Id.")
        session = session_manager.get(session_id)
        if session is None or session.user_id != user.id:
            raise HTTPException(status_code=404, detail="Сессия не найдена.")
        return session

    def require_material(session: Session, file_id: str) -> MaterialFile:
        file = session.materials.get(file_id)
        if file is None:
            raise HTTPException(status_code=404, detail="Файл не найден.")
        return file

    @app.post("/api/materials", response_model=MaterialsResponseModel)
    @app.post(
        "/api/slides",
        response_model=MaterialsResponseModel,
        include_in_schema=False,
    )
    async def upload_material(
        request: Request,
        x_session_id: str | None = Header(default=None, alias="X-Session-Id"),
    ) -> MaterialsResponseModel:
        session = require_session(request, x_session_id)
        filename = unquote(request.headers.get("x-filename", ""))
        if not filename:
            raise HTTPException(status_code=400, detail="Не указано имя файла.")

        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_FILE_BYTES:
                raise HTTPException(status_code=413, detail="Файл больше 50 МБ.")
            data.extend(chunk)

        try:
            stored = session.materials.add(filename, bytes(data))
        except MaterialError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

        session_manager.touch(session.session_id)
        logger.info(
            "material upload session=%s file=%s kind=%s mime=%s size=%d chars=%d files=%d",
            session.session_id,
            stored.name,
            stored.kind,
            stored.mime,
            stored.size,
            stored.chars,
            len(session.materials.files),
        )
        return _materials_payload(session.materials.files)

    @app.get("/api/materials", response_model=MaterialsResponseModel)
    @app.get(
        "/api/slides",
        response_model=MaterialsResponseModel,
        include_in_schema=False,
    )
    def list_materials(
        request: Request,
        x_session_id: str | None = Header(default=None, alias="X-Session-Id"),
    ) -> MaterialsResponseModel:
        session = require_session(request, x_session_id)
        return _materials_payload(session.materials.files)

    @app.get("/api/materials/{file_id}/preview")
    @app.get(
        "/api/slides/{file_id}/preview",
        include_in_schema=False,
    )
    def material_preview(
        request: Request,
        file_id: str,
        x_session_id: str | None = Header(default=None, alias="X-Session-Id"),
    ) -> Response:
        session = require_session(request, x_session_id)
        file = require_material(session, file_id)
        if file.kind == "photo":
            return Response(content=file.data, media_type=file.mime)
        if file.preview is not None:
            return Response(content=file.preview, media_type="image/png")
        raise HTTPException(status_code=404, detail="Превью материала недоступно.")

    @app.get("/api/materials/{file_id}/content")
    @app.get(
        "/api/slides/{file_id}/content",
        include_in_schema=False,
    )
    def material_content(
        request: Request,
        file_id: str,
        x_session_id: str | None = Header(default=None, alias="X-Session-Id"),
    ) -> Response:
        session = require_session(request, x_session_id)
        file = require_material(session, file_id)
        return Response(
            content=file.data,
            media_type=file.mime,
            headers={
                "Content-Disposition": f"inline; filename*=UTF-8''{quote(file.name)}",
            },
        )

    @app.delete("/api/materials/{file_id}", response_model=MaterialsResponseModel)
    @app.delete(
        "/api/slides/{file_id}",
        response_model=MaterialsResponseModel,
        include_in_schema=False,
    )
    def delete_material(
        request: Request,
        file_id: str,
        x_session_id: str | None = Header(default=None, alias="X-Session-Id"),
    ) -> MaterialsResponseModel:
        session = require_session(request, x_session_id)
        if not session.materials.remove(file_id):
            raise HTTPException(status_code=404, detail="Файл не найден.")
        session_manager.touch(session.session_id)
        return _materials_payload(session.materials.files)

    @app.websocket("/ws")
    async def websocket_endpoint(websocket: WebSocket) -> None:
        origin = websocket.headers.get("origin")
        if origin is not None and origin not in allowed_origins:
            await websocket.close(code=1008)
            return
        user = resolved_current_user.resolve_websocket(websocket)
        if user is None:
            await websocket.close(code=1008)
            return
        await websocket.accept()
        sink = EventSink(websocket)
        session_id: str | None = None
        pipeline: AudioPipeline | None = None
        answer_task: asyncio.Task[None] | None = None

        async def stop_answer() -> None:
            nonlocal answer_task
            if answer_task is None:
                return
            answer_task.cancel()
            with suppress(asyncio.CancelledError):
                await answer_task
            answer_task = None

        async def run_answer(
            session: Session,
            answer_id: str,
            question: str,
            lecture_context: str,
            transcript_excerpt: str,
            images: Sequence[LLMImage],
        ) -> None:
            nonlocal answer_task

            def record_outcome(outcome: AnswerOutcome) -> None:
                session.answers.add(
                    AnswerRecord.from_outcome(
                        answer_id=answer_id,
                        question=question,
                        outcome=outcome,
                        created_at=resolved_clock.now(),
                    )
                )

            try:
                await _stream_llm_answer(
                    provider=resolved_llm,
                    sink=sink,
                    answer_id=answer_id,
                    question=question,
                    lecture_context=lecture_context,
                    transcript_excerpt=transcript_excerpt,
                    images=images,
                    session_id=session_id or "",
                    on_outcome=record_outcome,
                )
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception(
                    "answer stream failed session=%s answer=%s provider=%s model=%s",
                    session_id,
                    answer_id,
                    resolved_llm.provider_name,
                    resolved_llm.model,
                )
            finally:
                answer_task = None

        async def stop_pipeline() -> None:
            nonlocal pipeline
            if pipeline is not None:
                await pipeline.stop()
                pipeline = None

        def cancel_pipeline() -> None:
            nonlocal pipeline
            if pipeline is not None:
                pipeline.cancel()
                pipeline = None

        def start_recording(session: Session) -> None:
            nonlocal pipeline
            pipeline = AudioPipeline(
                session_id=session.session_id,
                config=resolved_audio_config,
                vad_factory=resolved_vad_factory,
                asr=resolved_asr,
                context=session.context,
                transcript=session.transcript,
                log_transcript=resolved_settings.log_transcript,
                send_event=sink.send,
                time_offset_ms=session.transcript.last_end_ms,
            )
            pipeline.start()

        async def start_new_session(context: str | None) -> Session:
            nonlocal session_id
            session = session_manager.start(context, user.id)
            session_id = session.session_id
            await sink.send(
                SessionStartedEvent(
                    type="session.started",
                    session_id=session.session_id,
                    started_at=session.started_at,
                    context=session.context,
                    restored=False,
                )
            )
            start_recording(session)
            return session

        async def end_session_for_limit(session: Session) -> None:
            nonlocal session_id
            await stop_answer()
            await stop_pipeline()
            if session_id == session.session_id:
                session_id = None
            ended = session_manager.end(session.session_id)
            await sink.send(_session_limit_error())
            if ended is not None:
                await sink.send(
                    SessionEndedEvent(
                        type="session.ended",
                        session_id=ended.session.session_id,
                        duration_ms=ended.duration_ms,
                    )
                )

        async def detach_missing_session() -> None:
            nonlocal session_id
            if session_id is None:
                return
            if session_manager.get(session_id) is not None:
                return
            cancel_pipeline()
            session_id = None

        async def send_transcript_replay(session: Session) -> None:
            for line in session.transcript.final_lines:
                await sink.send(
                    TranscriptFinalEvent(
                        type="transcript.final",
                        segment_id=line.segment_id,
                        text=line.text,
                        start_ms=line.start_ms,
                        end_ms=line.end_ms,
                        replay=True,
                    )
                )

        async def send_answer_history(session: Session) -> None:
            await sink.send(
                AnswerHistoryEvent(
                    type="answer.history",
                    answers=[
                        AnswerRecordPayload.from_record(record)
                        for record in session.answers.records
                    ],
                )
            )

        try:
            while True:
                message = await websocket.receive()
                if message["type"] == "websocket.disconnect":
                    break

                await detach_missing_session()
                if session_id is not None:
                    session = session_manager.get(session_id)
                    if session is not None and session_manager.is_over_duration_limit(session):
                        await end_session_for_limit(session)
                        continue

                raw_bytes = message.get("bytes")
                if raw_bytes is not None:
                    await _handle_audio_frame(
                        raw_bytes,
                        sink=sink,
                        session_id=session_id,
                        pipeline=pipeline,
                        session_manager=session_manager,
                    )
                    continue

                raw_text = message.get("text")
                if raw_text is None:
                    await sink.send(
                        _error(
                            code="invalid_audio",
                            message="Ожидалось JSON-событие или аудиофрейм.",
                            recoverable=True,
                        )
                    )
                    continue

                try:
                    event = _decode_client_event(raw_text)
                except json.JSONDecodeError:
                    await sink.send(
                        _error(
                            code="invalid_event",
                            message="Не удалось разобрать JSON.",
                            recoverable=True,
                        )
                    )
                    continue
                except ValidationError as exc:
                    await sink.send(_validation_error_event(exc))
                    continue

                if isinstance(event, SessionStartEvent):
                    if session_id is not None:
                        await sink.send(
                            _error(
                                code="invalid_event",
                                message="Сессия уже начата.",
                                recoverable=True,
                            )
                        )
                        continue
                    await start_new_session(event.context)
                elif isinstance(event, SessionRestoreEvent):
                    if session_id is not None and session_id != event.session_id:
                        await sink.send(
                            _error(
                                code="invalid_event",
                                message="К этой сессии уже подключено другое соединение.",
                                recoverable=True,
                            )
                        )
                        continue
                    session = session_manager.get(event.session_id)
                    if session is None or session.user_id != user.id:
                        await sink.send(_session_not_found_error())
                        continue
                    if session_manager.is_over_duration_limit(session):
                        await end_session_for_limit(session)
                        continue
                    await stop_pipeline()
                    session_manager.touch(session.session_id)
                    session_id = session.session_id
                    await sink.send(
                        SessionStartedEvent(
                            type="session.started",
                            session_id=session.session_id,
                            started_at=session.started_at,
                            context=session.context,
                            restored=True,
                        )
                    )
                    await send_answer_history(session)
                    await send_transcript_replay(session)
                    start_recording(session)
                elif isinstance(event, SessionStopEvent):
                    if session_id is None:
                        await sink.send(_not_started_error())
                        continue
                    await stop_pipeline()
                    session_manager.touch(session_id)
                    session = session_manager.get(session_id)
                    if session is None:
                        session_id = None
                        await sink.send(_not_started_error())
                        continue
                    await sink.send(
                        SessionPausedEvent(
                            type="session.paused",
                            session_id=session.session_id,
                        )
                    )
                elif isinstance(event, SessionContextEvent):
                    if session_id is None:
                        await sink.send(_session_not_found_error())
                        continue
                    session = session_manager.update_context(session_id, event.context or None)
                    if session is None:
                        session_id = None
                        await sink.send(_session_not_found_error())
                        continue
                elif isinstance(event, SessionResetEvent):
                    if session_id is None:
                        await sink.send(_not_started_error())
                        continue
                    await stop_answer()
                    await stop_pipeline()
                    ended = session_manager.end(session_id)
                    session_id = None
                    if ended is not None:
                        await sink.send(
                            SessionEndedEvent(
                                type="session.ended",
                                session_id=ended.session.session_id,
                                duration_ms=ended.duration_ms,
                            )
                        )
                    await start_new_session(None)
                elif isinstance(event, AnswerRequestEvent):
                    if session_id is None:
                        await sink.send(_not_started_error())
                        continue
                    session = session_manager.get(session_id)
                    if session is None:
                        session_id = None
                        await sink.send(_not_started_error())
                        continue
                    if answer_task is not None and not answer_task.done():
                        await sink.send(
                            _error(
                                code="answer_in_progress",
                                message="Ответ уже формируется. Дождитесь его завершения.",
                                recoverable=True,
                            )
                        )
                        continue

                    session_manager.touch(session_id)
                    question = (event.question or "").strip()
                    if not question:
                        question = session.transcript.last_sentences() or ""
                    if not question:
                        await sink.send(
                            _error(
                                code="no_question",
                                message="Введите вопрос или дождитесь финальной фразы лекции.",
                                recoverable=True,
                            )
                        )
                        continue

                    lecture_context = session.context or ""
                    materials_excerpt = session.materials.prompt_excerpt()
                    if materials_excerpt:
                        lecture_context = (
                            f"{lecture_context}\n\n{MATERIALS_PROMPT_HEADER}\n{materials_excerpt}"
                        ).strip()
                    transcript_excerpt = session.transcript.excerpt_last_minutes()
                    images = tuple(
                        LLMImage(data=file.data, mime=file.mime)
                        for file in session.materials.photos
                    )
                    answer_id = uuid4().hex
                    logger.info(
                        "answer request session=%s answer=%s provider=%s model=%s "
                        "question_chars=%d excerpt_chars=%d material_chars=%d photos=%d",
                        session_id,
                        answer_id,
                        resolved_llm.provider_name,
                        resolved_llm.model,
                        len(question),
                        len(transcript_excerpt),
                        len(materials_excerpt),
                        len(images),
                    )
                    answer_task = asyncio.create_task(
                        run_answer(
                            session,
                            answer_id,
                            question,
                            lecture_context,
                            transcript_excerpt,
                            images,
                        )
                    )
        except WebSocketDisconnect:
            pass
        finally:
            await stop_answer()
            cancel_pipeline()

    return app


async def _stream_llm_answer(
    *,
    provider: LLMProvider,
    sink: EventSink,
    answer_id: str,
    question: str,
    lecture_context: str,
    transcript_excerpt: str,
    session_id: str,
    on_outcome: Callable[[AnswerOutcome], None],
    images: Sequence[LLMImage] = (),
) -> None:
    await sink.send(
        AnswerStartedEvent(
            type="answer.started",
            answer_id=answer_id,
            question=question,
        )
    )

    started = perf_counter()
    first_token_ms: float | None = None
    parts: list[str] = []
    stream = provider.stream_answer(
        question=question,
        lecture_context=lecture_context,
        transcript_excerpt=transcript_excerpt,
        images=images,
    )
    try:
        async for delta in stream:
            if not delta:
                continue
            if first_token_ms is None:
                first_token_ms = (perf_counter() - started) * 1000
            parts.append(delta)
            await sink.send(
                AnswerDeltaEvent(
                    type="answer.delta",
                    answer_id=answer_id,
                    text=delta,
                )
            )
    except Exception:
        used_model, fallbacks = _stream_metadata(stream, provider)
        logger.exception(
            "llm failed session=%s answer=%s provider=%s model=%s fallbacks=%d "
            "first_token_ms=%.1f total_ms=%.1f chars=%d",
            session_id,
            answer_id,
            provider.provider_name,
            used_model,
            fallbacks,
            first_token_ms if first_token_ms is not None else -1.0,
            (perf_counter() - started) * 1000,
            sum(len(part) for part in parts),
        )
        on_outcome(AnswerOutcome(status="error", error=LLM_FAILURE_MESSAGE))
        await sink.send(
            _error(
                code="llm_failed",
                message=LLM_FAILURE_MESSAGE,
                recoverable=True,
            )
        )
        return

    text = "".join(parts)
    used_model, fallbacks = _stream_metadata(stream, provider)
    logger.info(
        "answer stream session=%s answer=%s provider=%s model=%s fallbacks=%d "
        "first_token_ms=%.1f total_ms=%.1f chars=%d",
        session_id,
        answer_id,
        provider.provider_name,
        used_model,
        fallbacks,
        first_token_ms if first_token_ms is not None else -1.0,
        (perf_counter() - started) * 1000,
        len(text),
    )
    on_outcome(AnswerOutcome(status="done", text=text))
    await sink.send(
        AnswerDoneEvent(
            type="answer.done",
            answer_id=answer_id,
            text=text,
        )
    )


def _stream_metadata(stream: object, provider: LLMProvider) -> tuple[str, int]:
    model = getattr(stream, "model_used", None) or provider.model
    fallbacks = getattr(stream, "fallback_count", 0)
    return str(model), int(fallbacks)


async def _handle_audio_frame(
    frame: bytes,
    *,
    sink: EventSink,
    session_id: str | None,
    pipeline: AudioPipeline | None,
    session_manager: SessionManager,
) -> None:
    if session_id is None:
        await sink.send(
            _error(
                code="invalid_audio",
                message="Сначала начните сессию.",
                recoverable=True,
            )
        )
        return
    if len(frame) > MAX_AUDIO_FRAME_BYTES:
        await sink.send(
            _error(
                code="invalid_audio",
                message="Аудиофрейм не должен превышать 64 КБ.",
                recoverable=True,
            )
        )
        return
    if len(frame) % 2 != 0:
        await sink.send(
            _error(
                code="invalid_audio",
                message="Некорректный аудиофрейм: ожидается PCM16 little-endian.",
                recoverable=True,
            )
        )
        return
    if pipeline is not None:
        pipeline.feed(frame)
    session_manager.touch(session_id)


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


def _materials_payload(files: Sequence[MaterialFile]) -> MaterialsResponseModel:
    return MaterialsResponseModel(
        files=[
            MaterialFileResponse(
                id=file.file_id,
                name=file.name,
                size=file.size,
                kind=file.kind,
                mime=file.mime,
                chars=file.chars,
                has_preview=file.has_preview,
            )
            for file in files
        ]
    )


def _not_started_error() -> ErrorEvent:
    return _error(
        code="invalid_event",
        message="Сначала начните сессию.",
        recoverable=True,
    )


def _session_limit_error() -> ErrorEvent:
    return _error(
        code="session_limit",
        message="Максимальная длительность сессии: 4 часа.",
        recoverable=False,
    )


def _session_not_found_error() -> ErrorEvent:
    return _error(
        code="session_not_found",
        message="Сессия не найдена или истекла. Начните новую.",
        recoverable=True,
    )


app = create_app()
