"""Shared JSON fixtures are the source of truth for the WebSocket contract."""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError

from app.events import ClientEvent, ServerEvent

CONTRACTS_DIR = Path(__file__).resolve().parents[3] / "contracts"

EXPECTED_CLIENT_EVENT_TYPES = {
    "session.start",
    "session.stop",
    "session.restore",
    "session.reset",
    "session.context",
    "answer.request",
}
EXPECTED_SERVER_EVENT_TYPES = {
    "session.started",
    "session.paused",
    "transcript.partial",
    "transcript.final",
    "answer.started",
    "answer.delta",
    "answer.done",
    "answer.history",
    "error",
    "session.ended",
}


def load_fixtures(kind: str) -> dict[str, dict[str, Any]]:
    fixtures: dict[str, dict[str, Any]] = {}
    for path in sorted((CONTRACTS_DIR / kind).glob("*.json")):
        with path.open(encoding="utf-8") as fixture_file:
            fixtures[path.stem] = json.load(fixture_file)
    return fixtures


def test_client_fixtures_match_client_event_contract() -> None:
    fixtures = load_fixtures("client")
    adapter = TypeAdapter(ClientEvent)

    assert set(fixtures) == EXPECTED_CLIENT_EVENT_TYPES
    for name, payload in fixtures.items():
        event = adapter.validate_python(payload)
        assert event.type == name


def test_server_fixtures_match_server_event_contract() -> None:
    fixtures = load_fixtures("server")
    adapter = TypeAdapter(ServerEvent)

    assert set(fixtures) == EXPECTED_SERVER_EVENT_TYPES
    for name, payload in fixtures.items():
        event = adapter.validate_python(payload)
        assert event.type == name


@pytest.mark.parametrize(
    "payload",
    [
        {"type": "unknown.event"},
        {"type": "session.start", "context": "x" * 4001},
        {"type": "session.start", "unexpected": True},
        {"type": "session.restore", "sessionId": ""},
        {"type": "session.restore"},
        {"type": "session.reset", "unexpected": True},
        {"type": "session.context", "context": "x" * 4001},
        {"type": "session.context"},
    ],
)
def test_client_contract_rejects_malformed_events(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(ClientEvent).validate_python(payload)


@pytest.mark.parametrize(
    "payload",
    [
        {"type": "session.started", "sessionId": "example", "startedAt": "not-a-date"},
        {"type": "session.started", "sessionId": "example", "startedAt": "2026-01-01T10:00:00Z"},
        {"type": "session.paused", "sessionId": ""},
        {"type": "session.ended", "sessionId": "example", "durationMs": -1},
        {
            "type": "answer.history",
            "answers": [
                {
                    "answerId": "",
                    "question": "Вопрос",
                    "status": "done",
                    "text": "Ответ",
                    "error": None,
                    "createdAt": "2026-01-01T10:00:00Z",
                }
            ],
        },
        {
            "type": "answer.history",
            "answers": [
                {
                    "answerId": "answer-1",
                    "question": "Вопрос",
                    "status": "pending",
                    "text": "Ответ",
                    "error": None,
                    "createdAt": "2026-01-01T10:00:00Z",
                }
            ],
        },
        {"type": "error", "code": "not_a_code", "message": "x", "recoverable": True},
    ],
)
def test_server_contract_rejects_malformed_events(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(ServerEvent).validate_python(payload)
