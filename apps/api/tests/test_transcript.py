"""Unit tests for the in-memory session transcript and its LLM excerpt."""

from app.transcript import SessionTranscript, TranscriptLine


def line(start_ms: int, text: str, duration_ms: int = 1_000) -> TranscriptLine:
    return TranscriptLine(
        segment_id=f"segment-{start_ms}",
        text=text,
        start_ms=start_ms,
        end_ms=start_ms + duration_ms,
    )


def test_last_final_text_is_the_latest_phrase() -> None:
    transcript = SessionTranscript()
    assert transcript.last_final_text() is None

    transcript.add_final(line(10_000, "Вторая"))
    transcript.add_final(line(2_000, "Первая"))

    assert [item.text for item in transcript.final_lines] == ["Первая", "Вторая"]
    assert transcript.last_final_text() == "Вторая"


def test_excerpt_contains_only_the_last_ten_minutes() -> None:
    transcript = SessionTranscript()
    transcript.add_final(line(0, "Старая фраза"))
    transcript.add_final(line(9 * 60_000, "Фраза в середине"))
    transcript.add_final(line(14 * 60_000, "Последняя фраза"))

    excerpt = transcript.excerpt_last_minutes(10)

    assert excerpt == "[9:00] Фраза в середине\n[14:00] Последняя фраза"
    assert "Старая фраза" not in excerpt


def test_empty_transcript_has_an_empty_excerpt() -> None:
    assert SessionTranscript().excerpt_last_minutes() == ""
