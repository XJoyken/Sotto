"""Audio pipeline behaviour through the real WebSocket endpoint.

These tests use deterministic fake VAD and ASR providers. The seam is the
WebSocket contract: binary PCM frames in, transcript events out.
"""

import logging
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from app.asr import FakeASR
from app.audio import AudioConfig, FakeVAD
from app.events import (
    ErrorEvent,
    ServerEvent,
    SessionEndedEvent,
    SessionStartedEvent,
    TranscriptPartialEvent,
    server_event_adapter,
)
from app.main import create_app


class FakeClock:
    def __init__(self) -> None:
        self._now = datetime(2026, 1, 1, 10, 0, tzinfo=UTC)

    def now(self) -> datetime:
        return self._now


TEST_AUDIO_CONFIG = AudioConfig(
    vad_window_ms=32,
    pre_roll_ms=128,
    hangover_ms=64,
    min_speech_ms=64,
    chunk_ms=200,
    overlap_ms=50,
)


def pcm16_tone(duration_ms: int, amplitude: int = 12000, frequency: int = 220) -> bytes:
    sample_count = 16000 * duration_ms // 1000
    time = np.arange(sample_count, dtype=np.float64) / 16000.0
    samples = (amplitude * np.sin(2 * np.pi * frequency * time)).astype(np.int16)
    return samples.tobytes()


def pcm16_silence(duration_ms: int) -> bytes:
    return b"\x00\x00" * (16000 * duration_ms // 1000)


def send_audio(socket: WebSocketTestSession, audio: bytes, frame_ms: int = 100) -> None:
    """Send audio in realistic 100 ms WebSocket frames."""
    frame_bytes = 16000 * frame_ms // 1000 * 2
    for offset in range(0, len(audio), frame_bytes):
        socket.send_bytes(audio[offset : offset + frame_bytes])


def receive_event(socket: WebSocketTestSession) -> ServerEvent:
    return server_event_adapter.validate_python(socket.receive_json())


def receive_until_ended(socket: WebSocketTestSession) -> list[ServerEvent]:
    events: list[ServerEvent] = []
    while True:
        event = receive_event(socket)
        events.append(event)
        if isinstance(event, SessionEndedEvent):
            return events


@contextmanager
def audio_session(
    *,
    asr: FakeASR | None = None,
    config: AudioConfig = TEST_AUDIO_CONFIG,
    context: str | None = None,
    vad: FakeVAD | None = None,
) -> Iterator[tuple[TestClient, WebSocketTestSession, str]]:
    app = create_app(
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        vad_factory=(lambda: vad) if vad is not None else (lambda: FakeVAD(threshold=1000.0)),
        asr_provider=asr or FakeASR(),
        audio_config=config,
    )
    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        if context is None:
            socket.send_json({"type": "session.start"})
        else:
            socket.send_json({"type": "session.start", "context": context})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)
        yield client, socket, started.session_id


def test_speech_frames_produce_partial_transcripts_after_each_chunk() -> None:
    asr = FakeASR(texts=["Первая фраза.", "Вторая фраза.", "Третья фраза.", "Четвёртая фраза."])
    with audio_session(asr=asr) as (_, socket, _):
        send_audio(socket, pcm16_tone(608))
        socket.send_json({"type": "session.stop"})
        events = receive_until_ended(socket)

    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]
    assert len(partials) >= 3
    assert len({partial.segment_id for partial in partials}) == 1
    assert partials[-1].text == "Первая фраза. Вторая фраза. Третья фраза. Четвёртая фраза."
    assert partials[0].start_ms == 0
    assert partials[-1].end_ms == 608
    assert not any(event.type == "transcript.final" for event in events)
    assert len(asr.calls) == len(partials)


def test_speech_is_chunked_with_overlap_between_chunks() -> None:
    asr = FakeASR()
    short_chunks = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=0,
        hangover_ms=32,
        min_speech_ms=32,
        chunk_ms=1000,
        overlap_ms=200,
    )
    with audio_session(asr=asr, config=short_chunks) as (_, socket, _):
        send_audio(socket, pcm16_tone(2500))
        socket.send_json({"type": "session.stop"})
        receive_until_ended(socket)

    assert len(asr.calls) == 3
    first = asr.calls[0].audio
    second = asr.calls[1].audio
    overlap_bytes = 200 * 16 * 2
    assert len(first) == 1000 * 16 * 2
    assert second[:overlap_bytes] == first[-overlap_bytes:]


def test_silence_never_reaches_asr() -> None:
    asr = FakeASR()
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_silence(1000))
        socket.send_json({"type": "session.stop"})
        events = receive_until_ended(socket)

    assert asr.calls == []
    assert not any(isinstance(event, TranscriptPartialEvent) for event in events)


def test_speech_shorter_than_minimum_is_not_sent_to_asr() -> None:
    asr = FakeASR()
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(32))
        socket.send_bytes(pcm16_silence(100))
        socket.send_json({"type": "session.stop"})
        events = receive_until_ended(socket)

    assert asr.calls == []
    assert not any(isinstance(event, TranscriptPartialEvent) for event in events)


def test_lecture_context_is_passed_to_asr_as_a_truncated_prompt() -> None:
    asr = FakeASR()
    context = "Т" * 1000
    with audio_session(asr=asr, context=context) as (_, socket, _):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        receive_until_ended(socket)

    assert asr.prompts
    assert all(prompt == context[:800] for prompt in asr.prompts)


def test_pre_roll_keeps_audio_before_the_first_speech_window() -> None:
    asr = FakeASR()
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_silence(128))
        socket.send_bytes(pcm16_tone(200))
        socket.send_json({"type": "session.stop"})
        events = receive_until_ended(socket)

    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]
    assert partials
    assert partials[0].start_ms == 0
    assert asr.calls[0].audio[: len(pcm16_silence(128))] == pcm16_silence(128)


def test_invalid_and_oversized_binary_frames_return_invalid_audio_and_keep_socket_open() -> None:
    app = create_app(
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        vad_factory=lambda: FakeVAD(threshold=1000.0),
        asr_provider=FakeASR(),
        audio_config=TEST_AUDIO_CONFIG,
    )
    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_bytes(b"\x00\x00")
        before_start = receive_event(socket)
        assert isinstance(before_start, ErrorEvent)
        assert before_start.code == "invalid_audio"
        assert before_start.recoverable is True

        socket.send_json({"type": "session.start"})
        started = receive_event(socket)
        assert isinstance(started, SessionStartedEvent)

        socket.send_bytes(b"\x01")
        odd = receive_event(socket)
        assert isinstance(odd, ErrorEvent)
        assert odd.code == "invalid_audio"

        socket.send_bytes(b"\x00" * (64 * 1024 + 1))
        oversized = receive_event(socket)
        assert isinstance(oversized, ErrorEvent)
        assert oversized.code == "invalid_audio"

        socket.send_bytes(b"\x00" * (64 * 1024))
        socket.send_json({"type": "session.stop"})
        events = receive_until_ended(socket)

    assert not any(isinstance(event, ErrorEvent) for event in events)


def test_asr_error_is_recoverable_and_session_still_ends_cleanly() -> None:
    asr = FakeASR(error=RuntimeError("asr exploded"))
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_ended(socket)

    errors = [event for event in events if isinstance(event, ErrorEvent)]
    assert errors
    assert errors[0].code == "asr_failed"
    assert errors[0].recoverable is True
    assert isinstance(events[-1], SessionEndedEvent)


def test_oldest_queued_chunk_is_dropped_when_asr_falls_behind(
    caplog: pytest.LogCaptureFixture,
) -> None:
    asr = FakeASR(delay_seconds=0.05)
    fast_config = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=0,
        hangover_ms=32,
        min_speech_ms=32,
        chunk_ms=100,
        overlap_ms=20,
    )
    with (
        audio_session(asr=asr, config=fast_config) as (_, socket, _),
        caplog.at_level(logging.WARNING, logger="app.pipeline"),
    ):
        socket.send_bytes(pcm16_tone(1200))
        socket.send_json({"type": "session.stop"})
        receive_until_ended(socket)

    assert len(asr.calls) <= 4
    assert len(asr.calls) < 12
    assert any("dropped" in record.message for record in caplog.records)


def test_audio_session_does_not_create_files_on_disk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    before = _snapshot(tmp_path)

    asr = FakeASR()
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(600))
        socket.send_json({"type": "session.stop"})
        receive_until_ended(socket)

    assert asr.calls
    assert _snapshot(tmp_path) == before


def _snapshot(root: Path) -> set[str]:
    return {str(path.relative_to(root)) for path in root.rglob("*") if path.is_file()}


def test_frames_sent_in_small_pieces_are_reassembled_into_vad_windows() -> None:
    asr = FakeASR()
    with audio_session(asr=asr) as (_, socket, _):
        speech = pcm16_tone(300)
        for offset in range(0, len(speech), 334):
            socket.send_bytes(speech[offset : offset + 334])
        socket.send_json({"type": "session.stop"})
        events = receive_until_ended(socket)

    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]
    assert partials
    assert len(asr.calls) >= 1
