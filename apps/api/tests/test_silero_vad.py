"""Integration test for the real Silero VAD model through ONNX Runtime."""

import wave
from pathlib import Path

import numpy as np

from app.audio import SileroVAD

FIXTURES_DIR = Path(__file__).parent / "fixtures"
SPEECH_WAV = FIXTURES_DIR / "speech.wav"
WINDOW_SAMPLES = 512


def load_wav_pcm16(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wav_file:
        assert wav_file.getnchannels() == 1
        assert wav_file.getframerate() == 16000
        assert wav_file.getsampwidth() == 2
        raw = wav_file.readframes(wav_file.getnframes())
    return np.frombuffer(raw, dtype="<i2")


def speech_windows(samples: np.ndarray) -> list[bool]:
    vad = SileroVAD()
    decisions: list[bool] = []
    for start in range(0, len(samples) - WINDOW_SAMPLES + 1, WINDOW_SAMPLES):
        window = samples[start : start + WINDOW_SAMPLES].tobytes()
        decisions.append(vad.is_speech(window))
    return decisions


def test_silero_detects_speech_in_the_committed_fixture() -> None:
    decisions = speech_windows(load_wav_pcm16(SPEECH_WAV))

    assert len(decisions) > 50
    assert sum(decisions) > len(decisions) // 2
    assert any(not decision for decision in decisions)


def test_silero_treats_silence_as_non_speech() -> None:
    silence = np.zeros(WINDOW_SAMPLES * 20, dtype=np.int16)

    decisions = speech_windows(silence)

    assert decisions
    assert not any(decisions)
