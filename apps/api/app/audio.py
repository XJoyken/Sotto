"""Voice activity detection with an ONNX Silero model and a deterministic fake."""

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
import onnxruntime as ort

DEFAULT_MODEL_PATH = Path(__file__).parent / "models" / "silero_vad.onnx"
SILERO_SAMPLE_RATE = 16000
SILERO_WINDOW_SAMPLES = 512
SILERO_CONTEXT_SAMPLES = 64
SILERO_STATE_SHAPE = (2, 1, 128)


@dataclass(frozen=True)
class AudioConfig:
    """Timing knobs for the audio pipeline; tests use much shorter values."""

    sample_rate: int = 16000
    vad_window_ms: int = 32
    pre_roll_ms: int = 300
    hangover_ms: int = 300
    min_speech_ms: int = 250
    segment_pause_ms: int = 1200
    chunk_ms: int = 9000
    overlap_ms: int = 1000

    def __post_init__(self) -> None:
        if self.sample_rate != SILERO_SAMPLE_RATE:
            raise ValueError("Only 16 kHz audio is supported")
        if self.vad_window_ms <= 0:
            raise ValueError("vad_window_ms must be positive")
        if self.chunk_ms <= 0:
            raise ValueError("chunk_ms must be positive")
        if not 0 <= self.overlap_ms < self.chunk_ms:
            raise ValueError("overlap_ms must be smaller than chunk_ms")
        if self.min_speech_ms < 0 or self.pre_roll_ms < 0 or self.hangover_ms < 0:
            raise ValueError("Audio durations must not be negative")
        if self.segment_pause_ms < 0:
            raise ValueError("segment_pause_ms must not be negative")

    @property
    def window_samples(self) -> int:
        return self.sample_rate * self.vad_window_ms // 1000

    @property
    def window_bytes(self) -> int:
        return self.window_samples * 2

    def ms_to_samples(self, milliseconds: int) -> int:
        return self.sample_rate * milliseconds // 1000


class VAD(Protocol):
    """Per-session voice activity detector; one instance holds one stream's state."""

    def is_speech(self, window: bytes) -> bool: ...


class SileroVAD:
    """Silero VAD v5/v6 through ONNX Runtime, without PyTorch.

    The exported model consumes ``context + current 512-sample window`` (576
    samples) and carries an LSTM state of shape ``(2, 1, 128)``. The 64-sample
    context is the tail of the previous model input.
    """

    def __init__(
        self,
        model_path: Path | None = None,
        *,
        threshold: float = 0.5,
    ) -> None:
        options = ort.SessionOptions()
        options.inter_op_num_threads = 1
        options.intra_op_num_threads = 1
        self._session = ort.InferenceSession(
            str(model_path or DEFAULT_MODEL_PATH),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )
        self._threshold = threshold
        self._state = np.zeros(SILERO_STATE_SHAPE, dtype=np.float32)
        self._context = np.zeros(SILERO_CONTEXT_SAMPLES, dtype=np.float32)

    def is_speech(self, window: bytes) -> bool:
        samples = np.frombuffer(window, dtype="<i2").astype(np.float32) / 32768.0
        if samples.shape[0] != SILERO_WINDOW_SAMPLES:
            raise ValueError(
                f"Silero expects {SILERO_WINDOW_SAMPLES} samples per window, got {samples.shape[0]}"
            )

        model_input = np.concatenate((self._context, samples))[None, :]
        outputs = self._session.run(
            None,
            {
                "input": model_input,
                "state": self._state,
                "sr": np.array(SILERO_SAMPLE_RATE, dtype=np.int64),
            },
        )
        self._state = np.asarray(outputs[1], dtype=np.float32)
        self._context = model_input[0, -SILERO_CONTEXT_SAMPLES:].copy()
        probability = float(np.asarray(outputs[0]).reshape(-1)[0])
        return probability >= self._threshold


class FakeVAD:
    """Deterministic VAD for tests: energy threshold or a scripted decision list."""

    def __init__(
        self,
        *,
        threshold: float = 1000.0,
        script: Sequence[bool] | None = None,
    ) -> None:
        self._threshold = threshold
        self._script = list(script) if script is not None else None
        self._index = 0

    def is_speech(self, window: bytes) -> bool:
        if self._script is not None:
            if self._index >= len(self._script):
                return False
            decision = self._script[self._index]
            self._index += 1
            return decision

        samples = np.frombuffer(window, dtype="<i2").astype(np.float64)
        if samples.size == 0:
            return False
        rms = float(np.sqrt(np.mean(np.square(samples))))
        return rms >= self._threshold
