"""In-memory transcript used to build the LLM excerpt."""

from dataclasses import dataclass

DEFAULT_EXCERPT_MINUTES = 10


@dataclass(frozen=True)
class TranscriptLine:
    segment_id: str
    text: str
    start_ms: int
    end_ms: int


def format_timestamp(milliseconds: int) -> str:
    total_seconds = max(0, milliseconds) // 1000
    return f"{total_seconds // 60}:{total_seconds % 60:02d}"


class SessionTranscript:
    """Final lecture phrases in session order."""

    def __init__(self) -> None:
        self._lines: list[TranscriptLine] = []

    @property
    def final_lines(self) -> tuple[TranscriptLine, ...]:
        return tuple(self._lines)

    def add_final(self, line: TranscriptLine) -> None:
        self._lines.append(line)
        self._lines.sort(key=lambda item: (item.start_ms, item.end_ms))

    @property
    def last_end_ms(self) -> int:
        if not self._lines:
            return 0
        return max(line.end_ms for line in self._lines)

    def last_final_text(self) -> str | None:
        if not self._lines:
            return None
        return self._lines[-1].text

    def excerpt_last_minutes(self, minutes: int = DEFAULT_EXCERPT_MINUTES) -> str:
        """Return formatted final phrases from the tail of the lecture."""

        if not self._lines:
            return ""
        latest_end_ms = max(line.end_ms for line in self._lines)
        cutoff_ms = latest_end_ms - minutes * 60_000
        selected = [line for line in self._lines if line.end_ms >= cutoff_ms]
        return "\n".join(f"[{format_timestamp(line.start_ms)}] {line.text}" for line in selected)
