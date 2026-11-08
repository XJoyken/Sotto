"""Unit tests for the deterministic fake LLM."""

import asyncio
from collections.abc import AsyncIterator

import pytest

from app.llm import FakeLLM, LLMError, LLMImage


async def collect(stream: AsyncIterator[str]) -> list[str]:
    return [delta async for delta in stream]


def test_default_stream_has_several_deltas_that_sum_to_the_answer() -> None:
    llm = FakeLLM()

    deltas = asyncio.run(
        collect(
            llm.stream_answer(
                question="Что такое ML?",
                lecture_context="Тема лекции",
                transcript_excerpt="[0:00] Вступление",
            )
        )
    )

    assert len(deltas) > 1
    assert "".join(deltas) == "Это ответ на вопрос по материалам лекции."
    assert llm.calls[0].question == "Что такое ML?"
    assert llm.calls[0].lecture_context == "Тема лекции"
    assert llm.calls[0].transcript_excerpt == "[0:00] Вступление"
    assert llm.calls[0].images == ()


def test_images_are_recorded_on_the_call() -> None:
    llm = FakeLLM()
    first = LLMImage(data=b"\xff\xd8board", mime="image/jpeg")
    second = LLMImage(data=b"\x89PNGboard", mime="image/png")

    asyncio.run(
        collect(
            llm.stream_answer(
                question="Что на доске?",
                lecture_context="",
                transcript_excerpt="",
                images=[first, second],
            )
        )
    )

    assert llm.calls[0].images == (first, second)


def test_error_is_raised_before_any_delta() -> None:
    llm = FakeLLM(error=LLMError("no answer"))

    with pytest.raises(LLMError, match="no answer"):
        asyncio.run(
            collect(
                llm.stream_answer(
                    question="?",
                    lecture_context="",
                    transcript_excerpt="",
                )
            )
        )


def test_custom_deltas_are_streamed_in_order() -> None:
    llm = FakeLLM(deltas=["раз", "два", "три"])

    deltas = asyncio.run(
        collect(llm.stream_answer(question="?", lecture_context="", transcript_excerpt=""))
    )

    assert deltas == ["раз", "два", "три"]


def test_empty_delta_list_is_rejected() -> None:
    with pytest.raises(ValueError, match="at least one delta"):
        FakeLLM(deltas=[])
