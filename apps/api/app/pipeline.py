"""Per-session audio pipeline: PCM frames -> VAD windows -> speech chunks -> ASR."""

import asyncio
import logging
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from math import ceil
from time import perf_counter
from uuid import uuid4

from app.asr import ASRError, ASRProvider, ASRRateLimited
from app.audio import VAD, AudioConfig
from app.events import (
    ErrorEvent,
    ServerEvent,
    TranscriptFinalEvent,
    TranscriptPartialEvent,
)
from app.transcript import SessionTranscript, TranscriptLine

logger = logging.getLogger(__name__)

ASR_PROMPT_MAX_CHARS = 800
ASR_QUEUE_MAX_CHUNKS = 2
MAX_OVERLAP_WORDS = 12
_WORD_STRIP_CHARS = ".,!?;:—–-\"'«»()[]{}…"

SendEvent = Callable[[ServerEvent], Awaitable[None]]
VADFactory = Callable[[], VAD]


@dataclass(frozen=True)
class SpeechChunk:
    segment_id: str
    segment_start_ms: int
    audio: bytes
    start_ms: int
    end_ms: int


@dataclass(frozen=True)
class SegmentFinalize:
    """Marks the end of continuous speech after a long enough pause."""

    segment_id: str
    start_ms: int
    end_ms: int


type PipelineItem = SpeechChunk | SegmentFinalize | None


def _normalize_tokens(tokens: list[str]) -> list[str]:
    return [token.lower().strip(_WORD_STRIP_CHARS) for token in tokens]


def merge_overlapping_text(previous: str, new: str) -> str:
    """Remove the words repeated between two overlapping ASR chunks.

    The longest suffix of ``previous`` that matches a prefix of ``new`` is
    removed from ``new``. Words are compared case-insensitively and without
    leading/trailing punctuation. If nothing matches, ``new`` is returned as is,
    so no words are lost.
    """

    previous = previous.strip()
    new = new.strip()
    if not previous or not new:
        return new

    previous_tokens = previous.split()
    new_tokens = new.split()
    limit = min(len(previous_tokens), len(new_tokens), MAX_OVERLAP_WORDS)
    for size in range(limit, 0, -1):
        if _normalize_tokens(previous_tokens[-size:]) == _normalize_tokens(new_tokens[:size]):
            return " ".join(new_tokens[size:])
    return new


class AudioPipeline:
    """Consumes one session's audio, detects speech and serializes ASR calls."""

    def __init__(
        self,
        *,
        session_id: str,
        config: AudioConfig,
        vad_factory: VADFactory,
        asr: ASRProvider,
        context: str | None,
        transcript: SessionTranscript,
        log_transcript: bool = False,
        send_event: SendEvent,
        time_offset_ms: int = 0,
    ) -> None:
        self._session_id = session_id
        self._config = config
        self._time_offset_ms = max(0, time_offset_ms)
        self._vad_factory = vad_factory
        self._vad: VAD | None = None
        self._asr = asr
        self._prompt = context[:ASR_PROMPT_MAX_CHARS] if context else None
        self._transcript = transcript
        self._log_transcript = log_transcript
        self._send_event = send_event

        self._frames: asyncio.Queue[bytes | None] = asyncio.Queue()
        self._items: asyncio.Queue[PipelineItem] = asyncio.Queue()
        self._queued_chunks = 0
        self._ingest_task: asyncio.Task[None] | None = None
        self._asr_task: asyncio.Task[None] | None = None
        self._stopped = False

        self._pre_roll_windows = (
            ceil(config.pre_roll_ms / config.vad_window_ms) if config.pre_roll_ms else 0
        )
        self._hangover_samples = config.ms_to_samples(config.hangover_ms)
        self._segment_pause_samples = config.ms_to_samples(config.segment_pause_ms)
        self._min_speech_samples = config.ms_to_samples(config.min_speech_ms)
        self._chunk_samples = config.ms_to_samples(config.chunk_ms)
        self._overlap_samples = config.ms_to_samples(config.overlap_ms)
        self._overlap_bytes = self._overlap_samples * 2

        self._pre_roll: deque[tuple[int, bytes]] = deque(maxlen=self._pre_roll_windows or None)
        self._pending = bytearray()
        self._pending_start_sample = 0
        self._stream_samples = 0
        self._speaking = False
        self._segment_id = ""
        self._segment_start_sample = 0
        self._speech_samples = 0
        self._silence_samples = 0
        self._last_speech_end_sample = 0
        self._last_chunk_end_sample = 0
        self._chunks_emitted = 0
        self._chunk_index = 0

    def start(self) -> None:
        self._ingest_task = asyncio.create_task(self._ingest_frames())
        self._asr_task = asyncio.create_task(self._transcribe_chunks())

    def feed(self, frame: bytes) -> None:
        if self._stopped:
            return
        self._frames.put_nowait(frame)

    async def stop(self) -> None:
        """Flush the current speech segment, drain ASR, then stop both workers."""
        if self._stopped:
            return
        self._stopped = True
        self._frames.put_nowait(None)
        if self._ingest_task is not None:
            await self._ingest_task
        if self._asr_task is not None:
            await self._asr_task

    def cancel(self) -> None:
        """Drop buffered audio immediately (connection lost).

        Cancellation is intentionally not awaited: on WebSocket disconnect the
        ASGI loop may already be shutting down, and the workers hold no
        resources that need a graceful drain.
        """
        self._stopped = True
        for task in (self._ingest_task, self._asr_task):
            if task is not None:
                task.cancel()
                task.add_done_callback(_consume_task_result)

    async def _ingest_frames(self) -> None:
        buffer = bytearray()
        while True:
            frame = await self._frames.get()
            if frame is None:
                break
            buffer.extend(frame)
            while len(buffer) >= self._config.window_bytes:
                window = bytes(buffer[: self._config.window_bytes])
                del buffer[: self._config.window_bytes]
                self._process_window(window)

        self._finish_segment()
        self._enqueue_item(None)

    def _process_window(self, window: bytes) -> None:
        window_start = self._stream_samples
        self._stream_samples += self._config.window_samples
        window_end = self._stream_samples
        speech = self._vad_instance().is_speech(window)

        if not self._speaking:
            if speech:
                self._begin_segment(window, window_start, window_end)
            elif self._pre_roll_windows:
                self._pre_roll.append((window_start, window))
            return

        self._pending.extend(window)
        if speech:
            self._speech_samples += self._config.window_samples
            self._last_speech_end_sample = window_end
            self._silence_samples = 0
        else:
            self._silence_samples += self._config.window_samples

        self._emit_ready_chunks()

        if self._silence_samples >= self._segment_pause_samples:
            self._finish_segment()

    def _begin_segment(self, window: bytes, window_start: int, window_end: int) -> None:
        self._speaking = True
        self._segment_id = uuid4().hex
        self._pending = bytearray()
        if self._pre_roll:
            self._pending_start_sample = self._pre_roll[0][0]
            for _, pre_roll_window in self._pre_roll:
                self._pending.extend(pre_roll_window)
        else:
            self._pending_start_sample = window_start
        self._pending.extend(window)
        self._pre_roll.clear()
        self._segment_start_sample = self._pending_start_sample
        self._speech_samples = self._config.window_samples
        self._silence_samples = 0
        self._last_speech_end_sample = window_end
        self._chunks_emitted = 0
        self._emit_ready_chunks()

    def _emit_ready_chunks(self) -> None:
        while len(self._pending) >= self._chunk_samples * 2:
            chunk_audio = bytes(self._pending[: self._chunk_samples * 2])
            start_ms = self._sample_to_ms(self._pending_start_sample)
            end_sample = self._pending_start_sample + self._chunk_samples
            self._last_chunk_end_sample = max(self._last_chunk_end_sample, end_sample)
            self._enqueue_item(
                SpeechChunk(
                    segment_id=self._segment_id,
                    segment_start_ms=self._sample_to_ms(self._segment_start_sample),
                    audio=chunk_audio,
                    start_ms=start_ms,
                    end_ms=self._sample_to_ms(end_sample),
                )
            )
            self._chunks_emitted += 1
            advance_samples = self._chunk_samples - self._overlap_samples
            del self._pending[: advance_samples * 2]
            self._pending_start_sample += advance_samples

    def _finish_segment(self) -> None:
        if not self._speaking:
            return

        pending_end_sample = self._pending_start_sample + len(self._pending) // 2
        trim_end_sample = min(
            self._last_speech_end_sample + self._hangover_samples,
            pending_end_sample,
        )
        trim_bytes = (trim_end_sample - self._pending_start_sample) * 2
        if 0 < trim_bytes < len(self._pending):
            del self._pending[trim_bytes:]

        enough_speech = self._speech_samples >= self._min_speech_samples
        if enough_speech:
            should_flush = (
                len(self._pending) > 0
                if self._chunks_emitted == 0
                else len(self._pending) > self._overlap_bytes + self._min_speech_samples * 2
            )
            if should_flush:
                start_ms = self._sample_to_ms(self._pending_start_sample)
                end_sample = self._pending_start_sample + len(self._pending) // 2
                self._last_chunk_end_sample = max(self._last_chunk_end_sample, end_sample)
                self._enqueue_item(
                    SpeechChunk(
                        segment_id=self._segment_id,
                        segment_start_ms=self._sample_to_ms(self._segment_start_sample),
                        audio=bytes(self._pending),
                        start_ms=start_ms,
                        end_ms=self._sample_to_ms(end_sample),
                    )
                )
            final_end_sample = max(
                self._last_speech_end_sample,
                self._last_chunk_end_sample,
            )
            self._enqueue_item(
                SegmentFinalize(
                    segment_id=self._segment_id,
                    start_ms=self._sample_to_ms(self._segment_start_sample),
                    end_ms=self._sample_to_ms(final_end_sample),
                )
            )

        self._speaking = False
        self._pending = bytearray()
        self._pending_start_sample = 0
        self._speech_samples = 0
        self._silence_samples = 0
        self._last_speech_end_sample = 0
        self._last_chunk_end_sample = 0
        self._chunks_emitted = 0
        self._pre_roll.clear()

    def _enqueue_item(self, item: PipelineItem) -> None:
        if isinstance(item, SpeechChunk):
            if self._queued_chunks >= ASR_QUEUE_MAX_CHUNKS:
                self._drop_oldest_chunk()
            self._queued_chunks += 1
        self._items.put_nowait(item)

    def _drop_oldest_chunk(self) -> None:
        """Drop the oldest chunk, keeping control markers (finalize/sentinel) intact."""
        buffered: list[PipelineItem] = []
        while not self._items.empty():
            buffered.append(self._items.get_nowait())

        for index, candidate in enumerate(buffered):
            if isinstance(candidate, SpeechChunk):
                logger.warning(
                    "asr queue overflow: dropped oldest chunk segment=%s start_ms=%s end_ms=%s",
                    candidate.segment_id,
                    candidate.start_ms,
                    candidate.end_ms,
                )
                del buffered[index]
                self._queued_chunks -= 1
                break

        for candidate in buffered:
            self._items.put_nowait(candidate)

    async def _transcribe_chunks(self) -> None:
        segment_texts: dict[str, str] = {}
        while True:
            item = await self._items.get()
            if item is None:
                return
            if isinstance(item, SegmentFinalize):
                text = segment_texts.pop(item.segment_id, "")
                if text:
                    self._transcript.add_final(
                        TranscriptLine(
                            segment_id=item.segment_id,
                            text=text,
                            start_ms=item.start_ms,
                            end_ms=item.end_ms,
                        )
                    )
                    await self._send_event(
                        TranscriptFinalEvent(
                            type="transcript.final",
                            segment_id=item.segment_id,
                            text=text,
                            start_ms=item.start_ms,
                            end_ms=item.end_ms,
                        )
                    )
                continue

            chunk = item
            self._queued_chunks -= 1
            self._chunk_index += 1
            audio_seconds = len(chunk.audio) / 2 / self._config.sample_rate
            started = perf_counter()
            try:
                result = await self._asr.transcribe(
                    chunk.audio,
                    self._config.sample_rate,
                    None,
                    self._prompt,
                )
            except ASRRateLimited:
                logger.warning(
                    "asr rate limited session=%s chunk=%d provider=%s model=%s "
                    "audio_s=%.2f latency_ms=%.1f",
                    self._session_id,
                    self._chunk_index,
                    self._asr.provider_name,
                    self._asr.model,
                    audio_seconds,
                    (perf_counter() - started) * 1000,
                )
                await self._send_event(
                    ErrorEvent(
                        type="error",
                        code="rate_limited",
                        message="ASR временно ограничен по частоте запросов. Сессия продолжается.",
                        recoverable=True,
                    )
                )
                continue
            except ASRError:
                logger.exception(
                    "asr failed session=%s chunk=%d provider=%s model=%s "
                    "audio_s=%.2f latency_ms=%.1f",
                    self._session_id,
                    self._chunk_index,
                    self._asr.provider_name,
                    self._asr.model,
                    audio_seconds,
                    (perf_counter() - started) * 1000,
                )
                await self._send_event(
                    ErrorEvent(
                        type="error",
                        code="asr_failed",
                        message="Не удалось распознать фрагмент речи. Сессия продолжается.",
                        recoverable=True,
                    )
                )
                continue
            except Exception:
                logger.exception(
                    "asr raised an unexpected error session=%s chunk=%d "
                    "provider=%s model=%s audio_s=%.2f latency_ms=%.1f",
                    self._session_id,
                    self._chunk_index,
                    self._asr.provider_name,
                    self._asr.model,
                    audio_seconds,
                    (perf_counter() - started) * 1000,
                )
                await self._send_event(
                    ErrorEvent(
                        type="error",
                        code="asr_failed",
                        message="Не удалось распознать фрагмент речи. Сессия продолжается.",
                        recoverable=True,
                    )
                )
                continue

            latency_ms = (perf_counter() - started) * 1000
            text = result.text.strip()
            logger.info(
                "asr chunk session=%s chunk=%d provider=%s model=%s audio_s=%.2f "
                "latency_ms=%.1f chars=%d",
                self._session_id,
                self._chunk_index,
                self._asr.provider_name,
                self._asr.model,
                audio_seconds,
                latency_ms,
                len(text),
            )
            if not text:
                continue
            if self._log_transcript:
                logger.info(
                    "asr transcript session=%s chunk=%d segment=%s text=%s",
                    self._session_id,
                    self._chunk_index,
                    chunk.segment_id,
                    text,
                )

            previous = segment_texts.get(chunk.segment_id, "")
            merged = merge_overlapping_text(previous, text)
            accumulated = f"{previous} {merged}".strip() if merged else previous
            if not accumulated:
                continue
            segment_texts[chunk.segment_id] = accumulated
            await self._send_event(
                TranscriptPartialEvent(
                    type="transcript.partial",
                    segment_id=chunk.segment_id,
                    text=accumulated,
                    start_ms=chunk.segment_start_ms,
                    end_ms=chunk.end_ms,
                )
            )

    def _sample_to_ms(self, sample: int) -> int:
        return self._time_offset_ms + sample * 1000 // self._config.sample_rate

    def _vad_instance(self) -> VAD:
        if self._vad is None:
            self._vad = self._vad_factory()
        return self._vad


def _consume_task_result(task: asyncio.Task[None]) -> None:
    """Retrieve worker exceptions so cancelled tasks do not warn on GC."""
    if task.cancelled():
        return
    exception = task.exception()
    if exception is not None:
        logger.debug("audio pipeline worker stopped with error", exc_info=exception)
