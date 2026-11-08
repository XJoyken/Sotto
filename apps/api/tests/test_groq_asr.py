"""Unit tests for the Groq ASR adapter; HTTP is always mocked."""

import asyncio
import io
import wave
from collections.abc import Callable

import httpx
import pytest

from app.asr import ASRError, ASRRateLimited, ASRResult, ASRUnavailable
from app.groq_asr import GroqASR, pcm16_to_wav


def run_transcription(
    handler: Callable[[httpx.Request], httpx.Response],
    *,
    prompt: str | None = None,
    model: str = "whisper-large-v3-turbo",
) -> tuple[ASRResult, list[httpx.Request]]:
    requests: list[httpx.Request] = []

    def recording_handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return handler(request)

    async def scenario() -> ASRResult:
        asr = GroqASR(
            api_key="test-key",
            model=model,
            base_url="https://groq.test/openai/v1",
            transport=httpx.MockTransport(recording_handler),
        )
        try:
            return await asr.transcribe(
                b"\x00\x00" * 16_000,
                16_000,
                None,
                prompt,
            )
        finally:
            await asr.aclose()

    return asyncio.run(scenario()), requests


def test_successful_response_returns_text_language_and_duration() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"text": " Привет, это лекция. ", "language": "ru", "duration": 1.0},
        )

    result, requests = run_transcription(handler)

    assert result.text == "Привет, это лекция."
    assert result.language == "ru"
    assert result.duration_seconds == 1.0

    request = requests[0]
    assert str(request.url) == "https://groq.test/openai/v1/audio/transcriptions"
    assert request.headers["Authorization"] == "Bearer test-key"
    assert request.headers["Content-Type"].startswith("multipart/form-data")
    body = request.content
    assert b"whisper-large-v3-turbo" in body
    assert b"verbose_json" in body
    assert b"RIFF" in body
    assert b"WAVE" in body


def test_prompt_is_sent_as_a_multipart_field() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"text": "текст", "language": "ru"})

    _, requests = run_transcription(handler, prompt="машинное обучение")

    body = requests[0].content
    assert b'name="prompt"' in body
    assert "машинное обучение".encode() in body


def test_empty_prompt_is_not_sent() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"text": "текст"})

    _, requests = run_transcription(handler, prompt=None)

    assert b'name="prompt"' not in requests[0].content


def test_429_raises_rate_limited() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": {"message": "rate limit"}})

    with pytest.raises(ASRRateLimited):
        run_transcription(handler)


def test_5xx_raises_unavailable() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": {"message": "down"}})

    with pytest.raises(ASRUnavailable):
        run_transcription(handler)


def test_timeout_raises_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.TimeoutException("timed out", request=request)

    with pytest.raises(ASRUnavailable):
        run_transcription(handler)


def test_4xx_raises_a_generic_asr_error() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"message": "bad audio"}})

    with pytest.raises(ASRError):
        run_transcription(handler)


def test_invalid_json_and_missing_text_raise_asr_error() -> None:
    def invalid_json(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"not json")

    with pytest.raises(ASRError):
        run_transcription(invalid_json)

    def missing_text(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"language": "ru"})

    with pytest.raises(ASRError):
        run_transcription(missing_text)


def test_pcm16_to_wav_wraps_audio_in_memory() -> None:
    audio = bytes(range(256)) * 4
    wav_bytes = pcm16_to_wav(audio, 16_000)

    assert wav_bytes.startswith(b"RIFF")
    with wave.open(io.BytesIO(wav_bytes), "rb") as wav_file:
        assert wav_file.getnchannels() == 1
        assert wav_file.getsampwidth() == 2
        assert wav_file.getframerate() == 16_000
        assert wav_file.readframes(wav_file.getnframes()) == audio


def test_pcm16_to_wav_rejects_odd_length() -> None:
    with pytest.raises(ValueError, match="even"):
        pcm16_to_wav(b"\x00", 16_000)
