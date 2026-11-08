"""LLM provider seam and the deterministic fake used before Gemini is wired."""

import asyncio
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from typing import Protocol


class LLMError(Exception):
    """Raised when the answer provider cannot produce a response."""


class LLMRateLimited(LLMError):
    """The provider rejected the request because of a quota or rate limit."""


class LLMUnavailable(LLMError):
    """The provider timed out, lost the connection or returned a server error."""


@dataclass(frozen=True)
class LLMImage:
    """A photo attached to an answer request as model-readable image bytes."""

    data: bytes
    mime: str


@dataclass(frozen=True)
class LLMCall:
    question: str
    lecture_context: str
    transcript_excerpt: str
    images: tuple[LLMImage, ...] = ()


class LLMProvider(Protocol):
    provider_name: str
    model: str

    def stream_answer(
        self,
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
        images: Sequence[LLMImage] = (),
    ) -> AsyncIterator[str]: ...

    async def aclose(self) -> None: ...


DEFAULT_DELTAS: tuple[str, ...] = (
    "Это ответ ",
    "на вопрос ",
    "по материалам ",
    "лекции.",
)


class FakeLLM:
    """Deterministic, offline LLM with configurable deltas, delay and failure."""

    provider_name = "fake"
    model = "fake-llm"

    def __init__(
        self,
        *,
        deltas: Sequence[str] | None = None,
        delay_seconds: float = 0.0,
        error: Exception | None = None,
    ) -> None:
        self._deltas = list(deltas) if deltas is not None else list(DEFAULT_DELTAS)
        if not self._deltas:
            raise ValueError("FakeLLM needs at least one delta")
        self._delay_seconds = delay_seconds
        self._error = error
        self.calls: list[LLMCall] = []

    def stream_answer(
        self,
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
        images: Sequence[LLMImage] = (),
    ) -> AsyncIterator[str]:
        self.calls.append(
            LLMCall(
                question=question,
                lecture_context=lecture_context,
                transcript_excerpt=transcript_excerpt,
                images=tuple(images),
            )
        )
        return self._stream()

    async def _stream(self) -> AsyncIterator[str]:
        if self._delay_seconds > 0:
            await asyncio.sleep(self._delay_seconds)
        if self._error is not None:
            raise self._error
        for delta in self._deltas:
            if self._delay_seconds > 0:
                await asyncio.sleep(self._delay_seconds)
            yield delta

    async def aclose(self) -> None:
        return None
