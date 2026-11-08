"""Unit tests for the word-level overlap merge between ASR chunks."""

from app.pipeline import merge_overlapping_text


def test_removes_the_longest_repeated_suffix_and_prefix() -> None:
    assert (
        merge_overlapping_text(
            "Сегодня мы разберём машинное обучение",
            "машинное обучение — это метод",
        )
        == "— это метод"
    )


def test_ignores_case_and_surrounding_punctuation() -> None:
    assert (
        merge_overlapping_text(
            "Это НЕЙРОННЫЕ сети.",
            "«Нейронные сети» — модель.",
        )
        == "— модель."
    )


def test_keeps_every_word_when_there_is_no_overlap() -> None:
    assert merge_overlapping_text("Первая мысль", "Совершенно другая тема") == (
        "Совершенно другая тема"
    )


def test_removes_a_single_repeated_word() -> None:
    assert merge_overlapping_text("раздел обучения", "обучения и статистики") == ("и статистики")
    assert merge_overlapping_text("раздел обучение", "обучение и статистика") == ("и статистика")


def test_handles_empty_texts() -> None:
    assert merge_overlapping_text("", "новый текст") == "новый текст"
    assert merge_overlapping_text("старый текст", "") == ""
    assert merge_overlapping_text("", "") == ""
