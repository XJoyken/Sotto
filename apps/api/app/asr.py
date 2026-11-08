"""ASR provider seam and the deterministic fake used until the Groq adapter lands."""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class ASRResult:
    text: str
    language: str | None = None
    duration_seconds: float = 0.0


@dataclass(frozen=True)
class ASRCall:
    audio: bytes
    sample_rate: int
    language_hint: str | None
    prompt: str | None


class ASRProvider(Protocol):
    async def transcribe(
        self,
        audio: bytes,
        sample_rate: int,
        language_hint: str | None,
        prompt: str | None,
    ) -> ASRResult: ...


class FakeASR:
    """Deterministic, offline ASR with configurable text, delay and failure."""

    def __init__(
        self,
        *,
        text: str | None = None,
        texts: Sequence[str] | None = None,
        delay_seconds: float = 0.0,
        error: Exception | None = None,
    ) -> None:
        self._text = text or "Тестовая стенограмма."
        self._texts = list(texts) if texts is not None else None
        self._delay_seconds = delay_seconds
        self._error = error
        self.calls: list[ASRCall] = []
        self.prompts: list[str | None] = []

    async def transcribe(
        self,
        audio: bytes,
        sample_rate: int,
        language_hint: str | None,
        prompt: str | None,
    ) -> ASRResult:
        self.calls.append(
            ASRCall(
                audio=audio,
                sample_rate=sample_rate,
                language_hint=language_hint,
                prompt=prompt,
            )
        )
        self.prompts.append(prompt)
        if self._delay_seconds > 0:
            await asyncio.sleep(self._delay_seconds)
        if self._error is not None:
            raise self._error

        if self._texts is not None:
            index = min(len(self.calls) - 1, len(self._texts) - 1)
            text = self._texts[index]
        else:
            text = self._text
        return ASRResult(
            text=text,
            language="ru",
            duration_seconds=len(audio) / 2 / sample_rate,
        )
