"""Answer record assembly and history payload mapping."""

from datetime import UTC, datetime

from app.answers import AnswerOutcome, AnswerRecord
from app.events import AnswerRecordPayload


def test_outcome_becomes_a_record_and_a_history_payload() -> None:
    created_at = datetime(2026, 1, 1, 10, 0, tzinfo=UTC)

    record = AnswerRecord.from_outcome(
        answer_id="answer-1",
        question="Что такое предел?",
        outcome=AnswerOutcome(status="done", text="Предел функции."),
        created_at=created_at,
    )
    payload = AnswerRecordPayload.from_record(record)

    assert payload.answer_id == "answer-1"
    assert payload.question == "Что такое предел?"
    assert payload.status == "done"
    assert payload.text == "Предел функции."
    assert payload.error is None
    assert payload.created_at == created_at


def test_error_outcome_keeps_the_error_instead_of_answer_text() -> None:
    record = AnswerRecord.from_outcome(
        answer_id="answer-2",
        question="Что такое предел?",
        outcome=AnswerOutcome(status="error", error="Провайдер недоступен."),
        created_at=datetime(2026, 1, 1, 10, 1, tzinfo=UTC),
    )

    payload = AnswerRecordPayload.from_record(record)

    assert payload.status == "error"
    assert payload.text is None
    assert payload.error == "Провайдер недоступен."
