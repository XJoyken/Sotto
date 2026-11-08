"""Tests for the ordered Gemini fallback chain."""

import asyncio
import logging
from collections.abc import AsyncIterator, Sequence

import pytest

from app.fallback import FallbackLLM
from app.llm import LLMError, LLMUnavailable


class ScriptedLLM:
    provider_name = "fake"

    def __init__(
        self,
        model: str,
        *,
        deltas: Sequence[str] = (),
        error: Exception | None = None,
    ) -> None:
        self.model = model
        self._deltas = list(deltas)
        self._error = error
        self.calls = 0
        self.closed = False

    def stream_answer(
        self,
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
    ) -> AsyncIterator[str]:
        self.calls += 1
        return self._stream()

    async def _stream(self) -> AsyncIterator[str]:
        if self._error is not None:
            raise self._error
        for delta in self._deltas:
            yield delta

    async def aclose(self) -> None:
        self.closed = True


def collect(chain: FallbackLLM) -> list[str]:
    async def scenario() -> list[str]:
        return [
            delta
            async for delta in chain.stream_answer(
                question="?",
                lecture_context="",
                transcript_excerpt="",
            )
        ]

    return asyncio.run(scenario())


def test_primary_success_does_not_call_the_fallback() -> None:
    primary = ScriptedLLM("primary", deltas=["Ответ."])
    fallback = ScriptedLLM("fallback", deltas=["Лишний."])
    chain = FallbackLLM([primary, fallback])

    assert collect(chain) == ["Ответ."]
    assert primary.calls == 1
    assert fallback.calls == 0
    assert chain.last_used_model == "primary"


def test_rate_limit_falls_back_to_the_next_model() -> None:
    from app.llm import LLMRateLimited

    primary = ScriptedLLM("primary", error=LLMRateLimited("quota"))
    fallback = ScriptedLLM("fallback", deltas=["Ответ ", "с fallback."])
    chain = FallbackLLM([primary, fallback])

    assert collect(chain) == ["Ответ ", "с fallback."]
    assert primary.calls == 1
    assert fallback.calls == 1
    assert chain.last_used_model == "fallback"


def test_unavailable_falls_back_to_the_next_model() -> None:
    primary = ScriptedLLM("primary", error=LLMUnavailable("503"))
    fallback = ScriptedLLM("fallback", deltas=["ok"])
    chain = FallbackLLM([primary, fallback])

    assert collect(chain) == ["ok"]
    assert fallback.calls == 1


def test_generic_error_does_not_fall_back() -> None:
    primary = ScriptedLLM("primary", error=LLMError("bad model"))
    fallback = ScriptedLLM("fallback", deltas=["ok"])
    chain = FallbackLLM([primary, fallback])

    with pytest.raises(LLMError, match="bad model"):
        collect(chain)
    assert fallback.calls == 0


def test_failure_after_the_first_delta_is_not_restarted() -> None:
    class PartialLLM(ScriptedLLM):
        async def _stream(self) -> AsyncIterator[str]:
            yield "Частичный "
            raise LLMUnavailable("dropped")

    primary = PartialLLM("primary")
    fallback = ScriptedLLM("fallback", deltas=["Не должен появиться."])
    chain = FallbackLLM([primary, fallback])

    async def scenario() -> None:
        stream = chain.stream_answer(
            question="?",
            lecture_context="",
            transcript_excerpt="",
        )
        assert await anext(stream) == "Частичный "
        with pytest.raises(LLMError, match="first token"):
            await anext(stream)

    asyncio.run(scenario())
    assert fallback.calls == 0


def test_all_providers_failing_raises_the_last_error() -> None:
    from app.llm import LLMRateLimited

    first = ScriptedLLM("first", error=LLMRateLimited("quota"))
    second = ScriptedLLM("second", error=LLMUnavailable("down"))
    chain = FallbackLLM([first, second])

    with pytest.raises(LLMUnavailable, match="down"):
        collect(chain)


def test_fallback_order_is_preserved() -> None:
    from app.llm import LLMRateLimited

    first = ScriptedLLM("first", error=LLMRateLimited("quota"))
    second = ScriptedLLM("second", error=LLMUnavailable("down"))
    third = ScriptedLLM("third", deltas=["ok"])
    chain = FallbackLLM([first, second, third])

    assert collect(chain) == ["ok"]
    assert [first.calls, second.calls, third.calls] == [1, 1, 1]
    assert chain.last_used_model == "third"


def test_aclose_closes_every_provider() -> None:
    first = ScriptedLLM("first")
    second = ScriptedLLM("second")
    chain = FallbackLLM([first, second])

    asyncio.run(chain.aclose())

    assert first.closed is True
    assert second.closed is True


def test_empty_provider_list_is_rejected() -> None:
    with pytest.raises(ValueError, match="at least one"):
        FallbackLLM([])


def test_fallback_logs_the_reason_and_selected_model(
    caplog: pytest.LogCaptureFixture,
) -> None:
    from app.llm import LLMRateLimited

    primary = ScriptedLLM("primary", error=LLMRateLimited("quota"))
    fallback = ScriptedLLM("fallback", deltas=["ok"])
    chain = FallbackLLM([primary, fallback])

    with caplog.at_level(logging.INFO, logger="app.fallback"):
        assert collect(chain) == ["ok"]

    messages = [record.getMessage() for record in caplog.records]
    assert any("reason=LLMRateLimited" in message for message in messages)
    assert any("model=fallback" in message for message in messages)
    assert not any("ok" in message for message in messages)
