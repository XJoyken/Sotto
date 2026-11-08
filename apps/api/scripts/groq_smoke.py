"""Smoke-test the Groq ASR adapter against a local WAV file.

Usage (from the repository root):

    npm run smoke:asr -- apps/api/tests/fixtures/speech.wav
    npm run smoke:asr -- lecture.wav --prompt "машинное обучение" --language ru

The command prints the recognized text, detected language and response time.
It uses the real Groq endpoint and therefore needs ``GROQ_API_KEY``.
"""

import argparse
import asyncio
import sys
import wave
from pathlib import Path
from time import perf_counter


def read_wav(path: Path) -> tuple[bytes, int]:
    with wave.open(str(path), "rb") as wav_file:
        if wav_file.getnchannels() != 1:
            raise ValueError("Expected a mono WAV file")
        if wav_file.getsampwidth() != 2:
            raise ValueError("Expected 16-bit PCM WAV")
        sample_rate = wav_file.getframerate()
        frames = wav_file.readframes(wav_file.getnframes())
    if not frames:
        raise ValueError("WAV file contains no audio frames")
    return frames, sample_rate


async def transcribe(args: argparse.Namespace) -> None:
    apps_api = Path(__file__).resolve().parents[1]
    if str(apps_api) not in sys.path:
        sys.path.insert(0, str(apps_api))

    from app.config import Settings
    from app.groq_asr import GroqASR

    settings = Settings()
    api_key = settings.groq_api_key.get_secret_value().strip() if settings.groq_api_key else ""
    if not api_key:
        raise SystemExit(
            "GROQ_API_KEY is not set. Add it to the environment or the repository .env file."
        )

    audio, sample_rate = read_wav(args.audio_file)
    adapter = GroqASR(
        api_key=api_key,
        model=args.model or settings.groq_model,
        base_url=args.base_url or settings.groq_base_url,
        timeout_seconds=settings.groq_timeout_seconds,
    )
    started = perf_counter()
    try:
        result = await adapter.transcribe(audio, sample_rate, args.language, args.prompt)
    finally:
        await adapter.aclose()
    elapsed_ms = (perf_counter() - started) * 1000

    print(result.text)
    print(
        f"language={result.language or 'unknown'} "
        f"audio_s={len(audio) / 2 / sample_rate:.2f} "
        f"elapsed_ms={elapsed_ms:.0f} model={adapter.model}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Smoke-test Groq Whisper ASR.")
    parser.add_argument("audio_file", type=Path, help="Mono 16-bit PCM WAV file")
    parser.add_argument("--prompt", default=None, help="Lecture context sent to Whisper")
    parser.add_argument("--language", default=None, help="Optional ISO language hint")
    parser.add_argument("--model", default=None, help="Override GROQ_MODEL")
    parser.add_argument("--base-url", default=None, help="Override GROQ_BASE_URL")
    args = parser.parse_args()
    asyncio.run(transcribe(args))


if __name__ == "__main__":
    main()
