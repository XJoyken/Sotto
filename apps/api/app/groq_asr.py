"""Groq Whisper adapter using the OpenAI-compatible transcription endpoint."""

import io
import wave
from typing import Any

import httpx

from app.asr import (
    ASRError,
    ASRRateLimited,
    ASRResult,
    ASRUnavailable,
)

DEFAULT_BASE_URL = "https://api.groq.com/openai/v1"
DEFAULT_MODEL = "whisper-large-v3-turbo"


def pcm16_to_wav(audio: bytes, sample_rate: int) -> bytes:
    """Wrap mono PCM16 little-endian audio in a WAV container, entirely in memory."""

    if len(audio) % 2 != 0:
        raise ValueError("PCM16 audio must contain an even number of bytes")

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(audio)
    return buffer.getvalue()


class GroqASR:
    """Transcribe through ``POST /audio/transcriptions`` with automatic language detection."""

    provider_name = "groq"

    def __init__(
        self,
        *,
        api_key: str,
        model: str = DEFAULT_MODEL,
        base_url: str = DEFAULT_BASE_URL,
        timeout_seconds: float = 60.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.model = model
        self._client = httpx.AsyncClient(
            base_url=f"{base_url.rstrip('/')}/",
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=httpx.Timeout(timeout_seconds),
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def transcribe(
        self,
        audio: bytes,
        sample_rate: int,
        language_hint: str | None,
        prompt: str | None,
    ) -> ASRResult:
        wav_audio = pcm16_to_wav(audio, sample_rate)
        data: dict[str, str] = {
            "model": self.model,
            "response_format": "verbose_json",
            "temperature": "0",
        }
        if language_hint:
            data["language"] = language_hint
        if prompt:
            data["prompt"] = prompt

        try:
            response = await self._client.post(
                "audio/transcriptions",
                data=data,
                files={"file": ("audio.wav", wav_audio, "audio/wav")},
            )
        except httpx.TimeoutException as exc:
            raise ASRUnavailable("Groq transcription timed out") from exc
        except httpx.HTTPError as exc:
            raise ASRUnavailable("Groq transcription request failed") from exc

        if response.status_code == 429:
            raise ASRRateLimited("Groq rate limit reached")
        if response.status_code >= 500:
            raise ASRUnavailable(f"Groq returned HTTP {response.status_code}")
        if response.status_code >= 400:
            raise ASRError(f"Groq rejected the transcription request (HTTP {response.status_code})")

        try:
            payload: Any = response.json()
        except ValueError as exc:
            raise ASRError("Groq returned a non-JSON transcription response") from exc

        text = payload.get("text") if isinstance(payload, dict) else None
        if not isinstance(text, str):
            raise ASRError("Groq transcription response has no text")

        language = payload.get("language") if isinstance(payload, dict) else None
        duration = payload.get("duration") if isinstance(payload, dict) else None
        return ASRResult(
            text=text.strip(),
            language=language if isinstance(language, str) else None,
            duration_seconds=(
                float(duration)
                if isinstance(duration, int | float)
                else len(audio) / 2 / sample_rate
            ),
        )
