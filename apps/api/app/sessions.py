"""In-memory session state with an injectable clock and limits."""

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import uuid4

from app.answers import AnswerHistory
from app.materials import SessionMaterials
from app.previews import LibreOfficePreviewConverter, PreviewConverter
from app.transcript import SessionTranscript


class Clock(Protocol):
    """Minimal clock seam so tests can control time."""

    def now(self) -> datetime: ...


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


@dataclass(frozen=True)
class SessionLimits:
    max_duration: timedelta = timedelta(hours=4)
    idle_timeout: timedelta = timedelta(hours=1)


@dataclass
class Session:
    session_id: str
    user_id: str
    context: str | None
    started_at: datetime
    last_activity_at: datetime
    transcript: SessionTranscript = field(default_factory=SessionTranscript)
    materials: SessionMaterials = field(default_factory=SessionMaterials)
    answers: AnswerHistory = field(default_factory=AnswerHistory)


@dataclass(frozen=True)
class EndedSession:
    session: Session
    duration_ms: int


class SessionManager:
    """Process-local registry of active lecture sessions."""

    def __init__(
        self,
        clock: Clock,
        limits: SessionLimits | None = None,
        preview_converter: PreviewConverter | None = None,
    ) -> None:
        self._clock = clock
        self._limits = limits or SessionLimits()
        self._preview_converter = preview_converter or LibreOfficePreviewConverter()
        self._sessions: dict[str, Session] = {}

    @property
    def limits(self) -> SessionLimits:
        return self._limits

    def start(self, context: str | None, user_id: str) -> Session:
        now = self._clock.now()
        session = Session(
            session_id=uuid4().hex,
            user_id=user_id,
            context=context,
            started_at=now,
            last_activity_at=now,
            materials=SessionMaterials(preview_converter=self._preview_converter),
        )
        self._sessions[session.session_id] = session
        return session

    def get(self, session_id: str) -> Session | None:
        return self._sessions.get(session_id)

    def touch(self, session_id: str) -> Session | None:
        session = self._sessions.get(session_id)
        if session is not None:
            session.last_activity_at = self._clock.now()
        return session

    def update_context(self, session_id: str, context: str | None) -> Session | None:
        session = self._sessions.get(session_id)
        if session is not None:
            session.context = context
            session.last_activity_at = self._clock.now()
        return session

    def end(self, session_id: str) -> EndedSession | None:
        session = self._sessions.pop(session_id, None)
        if session is None:
            return None
        elapsed = self._clock.now() - session.started_at
        duration_ms = max(0, int(elapsed.total_seconds() * 1000))
        return EndedSession(session=session, duration_ms=duration_ms)

    def is_over_duration_limit(self, session: Session) -> bool:
        return self._clock.now() - session.started_at >= self._limits.max_duration

    def sweep_idle(self) -> list[str]:
        now = self._clock.now()
        expired = [
            session_id
            for session_id, session in self._sessions.items()
            if now - session.last_activity_at >= self._limits.idle_timeout
        ]
        for session_id in expired:
            del self._sessions[session_id]
        return expired
