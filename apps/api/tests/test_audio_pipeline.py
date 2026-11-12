"""Audio pipeline behaviour through the real WebSocket endpoint.

These tests use deterministic fake VAD and ASR providers. The seam is the
WebSocket contract: binary PCM frames in, transcript events out.
"""

import logging
import tempfile
from collections.abc import AsyncIterator, Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

from app.asr import ASRRateLimited, ASRUnavailable, FakeASR
from app.audio import AudioConfig, FakeVAD
from app.config import Settings
from app.events import (
    AnswerDeltaEvent,
    AnswerDoneEvent,
    AnswerHistoryEvent,
    AnswerStartedEvent,
    ErrorEvent,
    ServerEvent,
    SessionPausedEvent,
    SessionStartedEvent,
    TranscriptFinalEvent,
    TranscriptPartialEvent,
    server_event_adapter,
)
from app.fallback import FallbackLLM
from app.llm import FakeLLM, LLMError, LLMImage, LLMProvider, LLMRateLimited, LLMUnavailable
from tests.support import create_test_app


class FakeClock:
    def __init__(self) -> None:
        self._now = datetime(2026, 1, 1, 10, 0, tzinfo=UTC)

    def now(self) -> datetime:
        return self._now


class PartialLLM:
    provider_name = "partial"
    model = "partial-model"

    def stream_answer(
        self,
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
        images: Sequence[LLMImage] = (),
    ) -> AsyncIterator[str]:
        return self._stream()

    async def _stream(self) -> AsyncIterator[str]:
        yield "Частичный "
        raise LLMUnavailable("provider dropped")

    async def aclose(self) -> None:
        return None


TEST_AUDIO_CONFIG = AudioConfig(
    vad_window_ms=32,
    pre_roll_ms=128,
    hangover_ms=64,
    min_speech_ms=64,
    segment_pause_ms=512,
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


def receive_until_paused(socket: WebSocketTestSession) -> list[ServerEvent]:
    events: list[ServerEvent] = []
    while True:
        event = receive_event(socket)
        events.append(event)
        if isinstance(event, SessionPausedEvent):
            return events


def receive_until_final(socket: WebSocketTestSession) -> list[ServerEvent]:
    events: list[ServerEvent] = []
    while True:
        event = receive_event(socket)
        events.append(event)
        if isinstance(event, TranscriptFinalEvent):
            return events


def receive_until_answer_done(socket: WebSocketTestSession) -> list[ServerEvent]:
    events: list[ServerEvent] = []
    while True:
        event = receive_event(socket)
        events.append(event)
        if isinstance(event, AnswerDoneEvent):
            return events


@contextmanager
def audio_session(
    *,
    asr: FakeASR | None = None,
    llm: LLMProvider | None = None,
    config: AudioConfig = TEST_AUDIO_CONFIG,
    context: str | None = None,
    vad: FakeVAD | None = None,
    settings: Settings | None = None,
) -> Iterator[tuple[TestClient, WebSocketTestSession, str]]:
    app = create_test_app(
        settings=settings,
        clock=FakeClock(),
        sweeper_interval_seconds=None,
        vad_factory=(lambda: vad) if vad is not None else (lambda: FakeVAD(threshold=1000.0)),
        asr_provider=asr or FakeASR(),
        llm_provider=llm or FakeLLM(),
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
        events = receive_until_paused(socket)

    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]
    finals = [event for event in events if isinstance(event, TranscriptFinalEvent)]
    assert len(partials) >= 3
    assert len({partial.segment_id for partial in partials}) == 1
    assert partials[-1].text == "Первая фраза. Вторая фраза. Третья фраза. Четвёртая фраза."
    assert partials[0].start_ms == 0
    assert partials[-1].end_ms == 608
    assert len(finals) == 1
    assert finals[0].segment_id == partials[-1].segment_id
    assert finals[0].text == partials[-1].text
    assert len(asr.calls) == len(partials)


def test_speech_is_chunked_with_overlap_between_chunks() -> None:
    asr = FakeASR()
    short_chunks = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=0,
        hangover_ms=32,
        min_speech_ms=32,
        segment_pause_ms=512,
        chunk_ms=1000,
        overlap_ms=200,
    )
    with audio_session(asr=asr, config=short_chunks) as (_, socket, _):
        send_audio(socket, pcm16_tone(2500))
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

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
        events = receive_until_paused(socket)

    assert asr.calls == []
    assert not any(isinstance(event, TranscriptPartialEvent) for event in events)


def test_speech_shorter_than_minimum_is_not_sent_to_asr() -> None:
    asr = FakeASR()
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(32))
        socket.send_bytes(pcm16_silence(100))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    assert asr.calls == []
    assert not any(isinstance(event, TranscriptPartialEvent) for event in events)


def test_lecture_context_is_passed_to_asr_as_a_truncated_prompt() -> None:
    asr = FakeASR()
    context = "Т" * 1000
    with audio_session(asr=asr, context=context) as (_, socket, _):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    assert asr.prompts
    assert all(prompt == context[:800] for prompt in asr.prompts)


def test_pre_roll_keeps_audio_before_the_first_speech_window() -> None:
    asr = FakeASR()
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_silence(128))
        socket.send_bytes(pcm16_tone(200))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]
    assert partials
    assert partials[0].start_ms == 0
    assert asr.calls[0].audio[: len(pcm16_silence(128))] == pcm16_silence(128)


def test_invalid_and_oversized_binary_frames_return_invalid_audio_and_keep_socket_open() -> None:
    app = create_test_app(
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
        events = receive_until_paused(socket)

    assert not any(isinstance(event, ErrorEvent) for event in events)


def test_asr_error_is_recoverable_and_the_session_still_pauses_cleanly() -> None:
    asr = FakeASR(error=RuntimeError("asr exploded"))
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    errors = [event for event in events if isinstance(event, ErrorEvent)]
    assert errors
    assert errors[0].code == "asr_failed"
    assert errors[0].recoverable is True
    assert isinstance(events[-1], SessionPausedEvent)


def test_oldest_queued_chunk_is_dropped_when_asr_falls_behind(
    caplog: pytest.LogCaptureFixture,
) -> None:
    asr = FakeASR(delay_seconds=0.05)
    fast_config = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=0,
        hangover_ms=32,
        min_speech_ms=32,
        segment_pause_ms=512,
        chunk_ms=100,
        overlap_ms=20,
    )
    with (
        audio_session(asr=asr, config=fast_config) as (_, socket, _),
        caplog.at_level(logging.WARNING, logger="app.pipeline"),
    ):
        socket.send_bytes(pcm16_tone(1200))
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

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
        receive_until_paused(socket)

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
        events = receive_until_paused(socket)

    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]
    assert partials
    assert len(asr.calls) >= 1


def test_pause_shorter_than_threshold_keeps_the_segment_and_long_pause_finalizes_it() -> None:
    asr = FakeASR(texts=["Первая часть.", "Вторая часть.", "Третья часть.", "Четвёртая часть."])
    config = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=0,
        hangover_ms=32,
        min_speech_ms=32,
        segment_pause_ms=1200,
        chunk_ms=500,
        overlap_ms=100,
    )
    with audio_session(asr=asr, config=config) as (_, socket, _):
        send_audio(socket, pcm16_tone(300))
        send_audio(socket, pcm16_silence(500))
        send_audio(socket, pcm16_tone(300))
        send_audio(socket, pcm16_silence(1400))
        send_audio(socket, pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    finals = [event for event in events if isinstance(event, TranscriptFinalEvent)]
    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]

    # The 500 ms pause did not split the first two speech runs; the 1400 ms
    # pause did, so the final tone is a second segment.
    assert len(finals) == 2
    first, second = finals
    assert first.segment_id != second.segment_id
    assert first.start_ms < second.start_ms
    assert any(partial.segment_id == first.segment_id for partial in partials)
    assert any(partial.segment_id == second.segment_id for partial in partials)


def test_session_stop_finalizes_current_speech_before_session_paused() -> None:
    asr = FakeASR(text="Последняя фраза.")
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    finals = [event for event in events if isinstance(event, TranscriptFinalEvent)]
    assert len(finals) == 1
    assert finals[0].text == "Последняя фраза."
    assert isinstance(events[-1], SessionPausedEvent)
    assert events[-2] is finals[0]


def test_restore_continues_transcript_timestamps_after_the_last_final() -> None:
    asr = FakeASR(texts=["Первая фраза.", "Вторая фраза."])
    with audio_session(asr=asr) as (_, socket, session_id):
        send_audio(socket, pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        paused_events = receive_until_paused(socket)
        first_final = next(
            event for event in paused_events if isinstance(event, TranscriptFinalEvent)
        )

        socket.send_json({"type": "session.restore", "sessionId": session_id})
        restored = receive_event(socket)
        history = receive_event(socket)
        replayed = receive_event(socket)
        assert isinstance(restored, SessionStartedEvent)
        assert restored.restored is True
        assert isinstance(history, AnswerHistoryEvent)
        assert history.answers == []
        assert isinstance(replayed, TranscriptFinalEvent)
        assert replayed.segment_id == first_final.segment_id
        assert replayed.replay is True

        send_audio(socket, pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        second_paused = receive_until_paused(socket)

    second_final = next(event for event in second_paused if isinstance(event, TranscriptFinalEvent))
    assert second_final.text == "Вторая фраза."
    assert second_final.replay is False
    assert second_final.start_ms >= first_final.end_ms
    assert second_final.end_ms > second_final.start_ms


def test_overlapping_chunks_do_not_duplicate_words_in_the_final_text() -> None:
    asr = FakeASR(
        texts=[
            "Сегодня мы разберём машинное обучение.",
            "Машинное обучение — это раздел искусственного интеллекта.",
            "Искусственного интеллекта и статистики.",
        ]
    )
    with audio_session(asr=asr) as (_, socket, _):
        send_audio(socket, pcm16_tone(500))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    finals = [event for event in events if isinstance(event, TranscriptFinalEvent)]
    partials = [event for event in events if isinstance(event, TranscriptPartialEvent)]
    assert len(finals) == 1
    assert finals[0].text.count("машинное обучение") == 1
    assert finals[0].text.count("искусственного интеллекта") == 1
    assert "статистики" in finals[0].text
    assert partials[-1].text == finals[0].text


def test_chunks_without_overlap_keep_every_word() -> None:
    asr = FakeASR(texts=["Первая мысль.", "Совершенно другая тема.", "Третий вывод."])
    with audio_session(asr=asr) as (_, socket, _):
        send_audio(socket, pcm16_tone(500))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    finals = [event for event in events if isinstance(event, TranscriptFinalEvent)]
    assert len(finals) == 1
    assert finals[0].text == "Первая мысль. Совершенно другая тема. Третий вывод."


def test_transcript_timestamps_start_at_the_first_frame_and_never_go_backwards() -> None:
    asr = FakeASR()
    config = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=300,
        hangover_ms=64,
        min_speech_ms=64,
        segment_pause_ms=512,
        chunk_ms=200,
        overlap_ms=50,
    )
    with audio_session(asr=asr, config=config) as (_, socket, _):
        socket.send_bytes(pcm16_silence(128))
        send_audio(socket, pcm16_tone(300))
        send_audio(socket, pcm16_silence(700))
        send_audio(socket, pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    timed = [
        event
        for event in events
        if isinstance(event, (TranscriptPartialEvent, TranscriptFinalEvent))
    ]
    assert timed
    assert timed[0].start_ms == 0
    starts = [event.start_ms for event in timed]
    assert starts == sorted(starts)
    assert all(0 <= event.start_ms <= event.end_ms for event in timed)


def test_rate_limited_asr_is_recoverable_and_the_session_continues() -> None:
    asr = FakeASR(error=ASRRateLimited("quota exceeded"))
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    errors = [event for event in events if isinstance(event, ErrorEvent)]
    assert errors
    assert errors[0].code == "rate_limited"
    assert errors[0].recoverable is True
    assert isinstance(events[-1], SessionPausedEvent)


def test_unavailable_asr_is_reported_as_asr_failed() -> None:
    asr = FakeASR(error=ASRUnavailable("provider down"))
    with audio_session(asr=asr) as (_, socket, _):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    errors = [event for event in events if isinstance(event, ErrorEvent)]
    assert errors
    assert errors[0].code == "asr_failed"
    assert errors[0].recoverable is True
    assert isinstance(events[-1], SessionPausedEvent)


def test_asr_chunk_logs_metadata_but_not_transcript_text(
    caplog: pytest.LogCaptureFixture,
) -> None:
    asr = FakeASR(text="Секретная фраза лекции.")
    with (
        caplog.at_level(logging.INFO, logger="app.pipeline"),
        audio_session(asr=asr) as (_, socket, session_id),
    ):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    chunk_logs = [
        record.getMessage()
        for record in caplog.records
        if record.name == "app.pipeline" and record.getMessage().startswith("asr chunk")
    ]
    assert chunk_logs
    line = chunk_logs[0]
    assert f"session={session_id}" in line
    assert "chunk=1" in line
    assert "provider=fake" in line
    assert "model=fake" in line
    assert "audio_s=" in line
    assert "latency_ms=" in line
    assert "chars=" in line
    assert "Секретная фраза" not in line


def test_explicit_question_streams_answer_events_in_order() -> None:
    llm = FakeLLM(deltas=["Ответ ", "по материалам ", "лекции."])
    with audio_session(llm=llm, context="Тема: нейронные сети") as (_, socket, _):
        socket.send_json({"type": "answer.request", "question": "  Что такое нейросеть?  "})
        events = receive_until_answer_done(socket)
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    assert isinstance(events[0], AnswerStartedEvent)
    assert events[0].question == "Что такое нейросеть?"
    deltas = [event for event in events if isinstance(event, AnswerDeltaEvent)]
    done = events[-1]
    assert isinstance(done, AnswerDoneEvent)
    assert len(deltas) == 3
    assert "".join(delta.text for delta in deltas) == done.text == "Ответ по материалам лекции."
    assert llm.calls[0].question == "Что такое нейросеть?"
    assert llm.calls[0].lecture_context == "Тема: нейронные сети"
    assert llm.calls[0].transcript_excerpt == ""


def test_empty_question_uses_the_last_final_transcript_phrase() -> None:
    llm = FakeLLM(deltas=["Короткий ", "ответ."])
    with audio_session(llm=llm) as (_, socket, _):
        send_audio(socket, pcm16_tone(300))
        send_audio(socket, pcm16_silence(700))
        final_events = receive_until_final(socket)
        final = final_events[-1]
        assert isinstance(final, TranscriptFinalEvent)

        socket.send_json({"type": "answer.request"})
        answer_events = receive_until_answer_done(socket)
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    started = answer_events[0]
    assert isinstance(started, AnswerStartedEvent)
    assert started.question == final.text
    assert llm.calls[0].question == final.text
    assert f"[0:00] {final.text}" in llm.calls[0].transcript_excerpt


def test_no_question_and_empty_transcript_returns_no_question_without_calling_llm() -> None:
    llm = FakeLLM()
    with audio_session(llm=llm) as (_, socket, _):
        socket.send_json({"type": "answer.request"})
        error = receive_event(socket)
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    assert isinstance(error, ErrorEvent)
    assert error.code == "no_question"
    assert error.recoverable is True
    assert llm.calls == []


def test_second_answer_request_while_streaming_returns_answer_in_progress() -> None:
    llm = FakeLLM(deltas=["Часть 1 ", "Часть 2."], delay_seconds=0.1)
    with audio_session(llm=llm) as (_, socket, _):
        socket.send_json({"type": "answer.request", "question": "Первый вопрос"})
        started = receive_event(socket)
        assert isinstance(started, AnswerStartedEvent)

        socket.send_json({"type": "answer.request", "question": "Второй вопрос"})
        error = receive_event(socket)
        assert isinstance(error, ErrorEvent)
        assert error.code == "answer_in_progress"
        assert error.recoverable is True

        rest = receive_until_answer_done(socket)
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    assert isinstance(rest[-1], AnswerDoneEvent)
    assert len(llm.calls) == 1
    assert llm.calls[0].question == "Первый вопрос"


def test_llm_error_is_recoverable_and_the_session_stays_active() -> None:
    llm = FakeLLM(error=LLMError("provider exploded"))
    with audio_session(llm=llm) as (_, socket, _):
        socket.send_json({"type": "answer.request", "question": "Вопрос"})
        started = receive_event(socket)
        error = receive_event(socket)
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    assert isinstance(started, AnswerStartedEvent)
    assert isinstance(error, ErrorEvent)
    assert error.code == "llm_failed"
    assert error.recoverable is True
    assert isinstance(events[-1], SessionPausedEvent)
    assert len(llm.calls) == 1


def test_answer_logs_timings_and_characters_but_not_text(
    caplog: pytest.LogCaptureFixture,
) -> None:
    llm = FakeLLM(deltas=["Секретный ", "ответ."])
    with (
        caplog.at_level(logging.INFO, logger="app.main"),
        audio_session(llm=llm) as (_, socket, _),
    ):
        socket.send_json({"type": "answer.request", "question": "Вопрос"})
        receive_until_answer_done(socket)
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    logs = [
        record.getMessage()
        for record in caplog.records
        if record.name == "app.main" and record.getMessage().startswith("answer stream")
    ]
    assert logs
    line = logs[0]
    assert "first_token_ms=" in line
    assert "total_ms=" in line
    assert "chars=" in line
    assert "fallbacks=0" in line
    assert "provider=fake" in line
    assert "model=fake-llm" in line
    assert "Секретный" not in line


def test_final_end_ms_is_not_before_the_last_partial_end() -> None:
    config = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=0,
        hangover_ms=32,
        min_speech_ms=64,
        segment_pause_ms=512,
        chunk_ms=100,
        overlap_ms=20,
    )
    with audio_session(asr=FakeASR(), config=config) as (_, socket, _):
        send_audio(socket, pcm16_tone(250))
        send_audio(socket, pcm16_silence(700))
        events = receive_until_final(socket)
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    final = events[-1]
    assert isinstance(final, TranscriptFinalEvent)
    partial_ends = [
        event.end_ms
        for event in events
        if isinstance(event, TranscriptPartialEvent) and event.segment_id == final.segment_id
    ]
    assert partial_ends
    assert final.end_ms >= max(partial_ends)


def test_log_transcript_flag_logs_asr_text_only_when_enabled(
    caplog: pytest.LogCaptureFixture,
) -> None:
    asr = FakeASR(text="Текст для отладки.")
    with (
        caplog.at_level(logging.INFO, logger="app.pipeline"),
        audio_session(asr=asr, settings=Settings(log_transcript=True)) as (_, socket, _),
    ):
        socket.send_bytes(pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    transcript_logs = [
        record.getMessage()
        for record in caplog.records
        if record.name == "app.pipeline" and record.getMessage().startswith("asr transcript")
    ]
    assert transcript_logs
    assert "Текст для отладки." in transcript_logs[0]


def test_short_tail_after_the_overlap_is_not_sent_to_asr() -> None:
    asr = FakeASR(texts=["Основная фраза.", "Лишний хвост."])
    config = AudioConfig(
        vad_window_ms=32,
        pre_roll_ms=0,
        hangover_ms=32,
        min_speech_ms=250,
        segment_pause_ms=512,
        chunk_ms=200,
        overlap_ms=50,
    )
    with audio_session(asr=asr, config=config) as (_, socket, _):
        send_audio(socket, pcm16_tone(300))
        socket.send_json({"type": "session.stop"})
        events = receive_until_paused(socket)

    finals = [event for event in events if isinstance(event, TranscriptFinalEvent)]
    assert len(asr.calls) == 1
    assert finals[0].text == "Основная фраза."


def test_answer_uses_the_fallback_chain_when_the_primary_is_rate_limited() -> None:
    primary = FakeLLM(error=LLMRateLimited("quota"))
    fallback = FakeLLM(deltas=["Ответ ", "с резервной модели."])
    chain = FallbackLLM([primary, fallback])

    with audio_session(llm=chain) as (_, socket, _):
        socket.send_json({"type": "answer.request", "question": "Вопрос"})
        events = receive_until_answer_done(socket)
        socket.send_json({"type": "session.stop"})
        receive_until_paused(socket)

    done = events[-1]
    assert isinstance(done, AnswerDoneEvent)
    assert done.text == "Ответ с резервной модели."
    assert len(primary.calls) == 1
    assert len(fallback.calls) == 1


def test_all_llm_models_failing_returns_llm_failed_and_keeps_the_session() -> None:
    chain = FallbackLLM(
        [
            FakeLLM(error=LLMRateLimited("quota")),
            FakeLLM(error=LLMUnavailable("down")),
        ]
    )

    with audio_session(llm=chain) as (_, socket, _):
        socket.send_json({"type": "answer.request", "question": "Вопрос"})
        started = receive_event(socket)
        error = receive_event(socket)
        socket.send_json({"type": "session.stop"})
        paused = receive_until_paused(socket)

    assert isinstance(started, AnswerStartedEvent)
    assert isinstance(error, ErrorEvent)
    assert error.code == "llm_failed"
    assert error.recoverable is True
    assert isinstance(paused[-1], SessionPausedEvent)


def test_llm_failure_after_a_partial_delta_keeps_the_partial_text() -> None:
    with audio_session(llm=PartialLLM()) as (_, socket, _):
        socket.send_json({"type": "answer.request", "question": "Вопрос"})
        started = receive_event(socket)
        delta = receive_event(socket)
        error = receive_event(socket)
        socket.send_json({"type": "session.stop"})
        paused = receive_until_paused(socket)

    assert isinstance(started, AnswerStartedEvent)
    assert isinstance(delta, AnswerDeltaEvent)
    assert delta.text == "Частичный "
    assert isinstance(error, ErrorEvent)
    assert error.code == "llm_failed"
    assert error.recoverable is True
    assert isinstance(paused[-1], SessionPausedEvent)
