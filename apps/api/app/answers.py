"""Answer records stored on a lecture session."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

AnswerStatus = Literal["done", "error"]


@dataclass(frozen=True)
class AnswerOutcome:
    """Finished answer attempt before it is stored on the session."""

    status: AnswerStatus
    text: str | None = None
    error: str | None = None


@dataclass(frozen=True)
class AnswerRecord:
    """One finished answer attempt with the question it answered."""

    answer_id: str
    question: str
    status: AnswerStatus
    text: str | None
    error: str | None
    created_at: datetime

    @classmethod
    def from_outcome(
        cls,
        *,
        answer_id: str,
        question: str,
        outcome: AnswerOutcome,
        created_at: datetime,
    ) -> "AnswerRecord":
        return cls(
            answer_id=answer_id,
            question=question,
            status=outcome.status,
            text=outcome.text,
            error=outcome.error,
            created_at=created_at,
        )


@dataclass
class AnswerHistory:
    """Session-local ordered history of finished answers."""

    _records: list[AnswerRecord] = field(default_factory=list)

    @property
    def records(self) -> tuple[AnswerRecord, ...]:
        return tuple(self._records)

    def add(self, record: AnswerRecord) -> None:
        self._records.append(record)
