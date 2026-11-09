"""WebSocket event contract shared with the web client via ``contracts/`` fixtures."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from pydantic.alias_generators import to_camel

from app.answers import AnswerRecord, AnswerStatus

MAX_CONTEXT_CHARS = 4000

type ErrorCode = Literal[
    "invalid_event",
    "invalid_audio",
    "asr_failed",
    "llm_failed",
    "rate_limited",
    "no_question",
    "answer_in_progress",
    "session_limit",
    "session_not_found",
]


class ContractModel(BaseModel):
    """Base model: camelCase JSON, strict shape, accepts Python field names too."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        validate_by_name=True,
        validate_by_alias=True,
        serialize_by_alias=True,
        extra="forbid",
    )


# --- Client -> server -------------------------------------------------------


class SessionStartEvent(ContractModel):
    type: Literal["session.start"]
    context: str | None = Field(default=None, max_length=MAX_CONTEXT_CHARS)


class SessionRestoreEvent(ContractModel):
    type: Literal["session.restore"]
    session_id: str = Field(min_length=1)


class SessionResetEvent(ContractModel):
    type: Literal["session.reset"]


class AnswerRequestEvent(ContractModel):
    type: Literal["answer.request"]
    question: str | None = None


class SessionStopEvent(ContractModel):
    type: Literal["session.stop"]


class SessionContextEvent(ContractModel):
    type: Literal["session.context"]
    context: str = Field(max_length=MAX_CONTEXT_CHARS)


# --- Server -> client -------------------------------------------------------


class SessionStartedEvent(ContractModel):
    type: Literal["session.started"]
    session_id: str
    started_at: datetime
    context: str | None = Field(default=None, max_length=MAX_CONTEXT_CHARS)
    restored: bool


class SessionPausedEvent(ContractModel):
    type: Literal["session.paused"]
    session_id: str = Field(min_length=1)


class TranscriptPartialEvent(ContractModel):
    type: Literal["transcript.partial"]
    segment_id: str
    text: str
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)


class TranscriptFinalEvent(ContractModel):
    type: Literal["transcript.final"]
    segment_id: str
    text: str
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    replay: bool = False


class AnswerStartedEvent(ContractModel):
    type: Literal["answer.started"]
    answer_id: str
    question: str


class AnswerDeltaEvent(ContractModel):
    type: Literal["answer.delta"]
    answer_id: str
    text: str


class AnswerDoneEvent(ContractModel):
    type: Literal["answer.done"]
    answer_id: str
    text: str


class AnswerRecordPayload(ContractModel):
    answer_id: str = Field(min_length=1)
    question: str
    status: AnswerStatus
    text: str | None
    error: str | None
    created_at: datetime

    @classmethod
    def from_record(cls, record: AnswerRecord) -> "AnswerRecordPayload":
        return cls(
            answer_id=record.answer_id,
            question=record.question,
            status=record.status,
            text=record.text,
            error=record.error,
            created_at=record.created_at,
        )


class AnswerHistoryEvent(ContractModel):
    type: Literal["answer.history"]
    answers: list[AnswerRecordPayload]


class ErrorEvent(ContractModel):
    type: Literal["error"]
    code: ErrorCode
    message: str
    recoverable: bool


class SessionEndedEvent(ContractModel):
    type: Literal["session.ended"]
    session_id: str
    duration_ms: int = Field(ge=0)


type ClientEvent = Annotated[
    SessionStartEvent
    | SessionRestoreEvent
    | SessionResetEvent
    | AnswerRequestEvent
    | SessionStopEvent
    | SessionContextEvent,
    Field(discriminator="type"),
]

type ServerEvent = Annotated[
    SessionStartedEvent
    | SessionPausedEvent
    | TranscriptPartialEvent
    | TranscriptFinalEvent
    | AnswerStartedEvent
    | AnswerDeltaEvent
    | AnswerDoneEvent
    | AnswerHistoryEvent
    | ErrorEvent
    | SessionEndedEvent,
    Field(discriminator="type"),
]

client_event_adapter: TypeAdapter[ClientEvent] = TypeAdapter(ClientEvent)
server_event_adapter: TypeAdapter[ServerEvent] = TypeAdapter(ServerEvent)
