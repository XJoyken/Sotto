"""Answer records stored on a lecture session."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

AnswerStatus = Literal["done", "error"]


@dataclass(frozen=True)
class AnswerRecord:
    """One finished answer attempt with the question it answered."""

    answer_id: str
    question: str
    status: AnswerStatus
    text: str | None
    error: str | None
    created_at: datetime


@dataclass
class AnswerHistory:
    """Session-local ordered history of finished answers."""

    _records: list[AnswerRecord] = field(default_factory=list)

    @property
    def records(self) -> tuple[AnswerRecord, ...]:
        return tuple(self._records)

    def add(self, record: AnswerRecord) -> None:
        self._records.append(record)
