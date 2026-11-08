"""Unit tests for the Gemini adapter; the SDK client is always faked."""

import asyncio
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field
from typing import Any

import pytest
from google.genai import errors

from app.gemini_llm import SYSTEM_INSTRUCTION, GeminiLLM, build_prompt
from app.llm import LLMError, LLMImage, LLMRateLimited, LLMUnavailable


@dataclass
class Chunk:
    text: str | None


@dataclass
class FakeStream:
    chunks: list[Chunk]

    def __aiter__(self) -> AsyncIterator[Chunk]:
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[Chunk]:
        for chunk in self.chunks:
            yield chunk


@dataclass
class FakeModels:
    chunks: list[Chunk] = field(default_factory=list)
    error: Exception | None = None
    calls: list[dict[str, Any]] = field(default_factory=list)

    async def generate_content_stream(
        self,
        *,
        model: str,
        contents: Any,
        config: Any,
    ) -> FakeStream:
        self.calls.append({"model": model, "contents": contents, "config": config})
        if self.error is not None:
            raise self.error
        return FakeStream(self.chunks)


@dataclass
class FakeAio:
    models: FakeModels
    closed: bool = False

    async def aclose(self) -> None:
        self.closed = True


@dataclass
class FakeClient:
    models: FakeModels
    aio: FakeAio = field(init=False)

    def __post_init__(self) -> None:
        self.aio = FakeAio(models=self.models)


def collect(
    adapter: GeminiLLM, images: Sequence[LLMImage] = ()
) -> list[str]:
    async def scenario() -> list[str]:
        return [
            delta
            async for delta in adapter.stream_answer(
                question="Что такое машинное обучение?",
                lecture_context="Тема: машинное обучение",
                transcript_excerpt="[0:00] Вступление",
                images=images,
            )
        ]

    return asyncio.run(scenario())


def test_streams_chunks_and_sends_prompt_configuration() -> None:
    models = FakeModels(chunks=[Chunk("Ответ "), Chunk("по лекции."), Chunk(None), Chunk("")])
    adapter = GeminiLLM(
        api_key="test-key",
        model="gemini-test",
        client=FakeClient(models=models),
    )

    deltas = collect(adapter)

    assert deltas == ["Ответ ", "по лекции."]
    call = models.calls[0]
    assert call["model"] == "gemini-test"
    assert "Тема: машинное обучение" in call["contents"]
    assert "[0:00] Вступление" in call["contents"]
    assert "Что такое машинное обучение?" in call["contents"]
    config = call["config"]
    assert config.system_instruction == SYSTEM_INSTRUCTION
    assert config.temperature == 0.3
    assert config.thinking_config is not None
    assert config.thinking_config.thinking_budget == 0


def test_images_are_sent_as_inline_parts_next_to_the_text_prompt() -> None:
    models = FakeModels(chunks=[Chunk("Ответ.")])
    adapter = GeminiLLM(
        api_key="test-key",
        model="gemini-test",
        client=FakeClient(models=models),
    )
    images = [
        LLMImage(data=b"jpeg-board", mime="image/jpeg"),
        LLMImage(data=b"png-board", mime="image/png"),
    ]

    deltas = collect(adapter, images=images)

    assert deltas == ["Ответ."]
    contents = models.calls[0]["contents"]
    assert isinstance(contents, list)
    assert len(contents) == 3
    assert isinstance(contents[0], str)
    assert "Что такое машинное обучение?" in contents[0]
    assert contents[1].inline_data.mime_type == "image/jpeg"
    assert contents[1].inline_data.data == b"jpeg-board"
    assert contents[2].inline_data.mime_type == "image/png"
    assert contents[2].inline_data.data == b"png-board"


def test_prompt_marks_empty_context_and_transcript() -> None:
    prompt = build_prompt("Вопрос?", "", "")

    assert "Контекст лекции не указан." in prompt
    assert "Стенограмма пока пуста." in prompt


def test_prompt_truncates_context_to_4000_characters() -> None:
    prompt = build_prompt("Вопрос?", "x" * 5000, "текст")

    assert "x" * 4000 in prompt
    assert "x" * 4001 not in prompt


def test_system_instruction_requires_brief_answers_and_no_invented_slides() -> None:
    assert "3–6" in SYSTEM_INSTRUCTION
    assert "языке вопроса" in SYSTEM_INSTRUCTION
    assert "слайды" in SYSTEM_INSTRUCTION
    assert "НЕТ ДАННЫХ ЛЕКЦИИ:" in SYSTEM_INSTRUCTION


def test_system_instruction_requires_answering_the_question_instead_of_summarizing() -> None:
    assert "найди сам вопрос" in SYSTEM_INSTRUCTION
    assert "ответь именно на него" in SYSTEM_INSTRUCTION
    assert "не пересказывай" in SYSTEM_INSTRUCTION
    assert "не пиши конспект" in SYSTEM_INSTRUCTION


def test_system_instruction_forbids_refusals_and_requires_a_general_answer() -> None:
    assert "не отказывайся" in SYSTEM_INSTRUCTION
    assert "не хватает контекста" in SYSTEM_INSTRUCTION
    assert "данных лекции не хватает" in SYSTEM_INSTRUCTION
    assert "начни ответ" in SYSTEM_INSTRUCTION
    assert "общий ответ" in SYSTEM_INSTRUCTION
    assert "НЕТ ДАННЫХ ЛЕКЦИИ:" in SYSTEM_INSTRUCTION


def test_system_instruction_numbers_a_separate_answer_for_each_question() -> None:
    assert "вопросов несколько" in SYSTEM_INSTRUCTION
    assert "отдельным пунктом" in SYSTEM_INSTRUCTION
    assert "пронумеруй" in SYSTEM_INSTRUCTION


def test_system_instruction_merges_duplicate_questions() -> None:
    assert "Вопросы-дубли" in SYSTEM_INSTRUCTION
    assert "объедини" in SYSTEM_INSTRUCTION
    assert "относится к обоим" in SYSTEM_INSTRUCTION


def test_system_instruction_marks_missing_lecture_data_in_batches() -> None:
    assert "в начале всего ответа" in SYSTEM_INSTRUCTION
    assert "смешанной пачке" in SYSTEM_INSTRUCTION
    assert "общие знания" in SYSTEM_INSTRUCTION


def test_rate_limit_error_is_wrapped_in_rate_limited() -> None:
    models = FakeModels(
        error=errors.ClientError(
            429,
            {"error": {"code": 429, "message": "quota", "status": "RESOURCE_EXHAUSTED"}},
        )
    )
    adapter = GeminiLLM(api_key="test-key", client=FakeClient(models=models))

    with pytest.raises(LLMRateLimited):
        collect(adapter)


def test_server_error_is_wrapped_in_unavailable() -> None:
    models = FakeModels(error=errors.ServerError(503, {"error": {"code": 503, "message": "down"}}))
    adapter = GeminiLLM(api_key="test-key", client=FakeClient(models=models))

    with pytest.raises(LLMUnavailable):
        collect(adapter)


def test_timeout_is_wrapped_in_unavailable() -> None:
    models = FakeModels(error=TimeoutError("timed out"))
    adapter = GeminiLLM(api_key="test-key", client=FakeClient(models=models))

    with pytest.raises(LLMUnavailable):
        collect(adapter)


def test_invalid_request_is_not_a_fallback_error() -> None:
    models = FakeModels(
        error=errors.ClientError(400, {"error": {"code": 400, "message": "bad model"}})
    )
    adapter = GeminiLLM(api_key="test-key", client=FakeClient(models=models))

    with pytest.raises(LLMError) as error:
        collect(adapter)

    assert not isinstance(error.value, LLMRateLimited | LLMUnavailable)


def test_thinking_config_can_be_disabled_for_models_that_reject_it() -> None:
    models = FakeModels(chunks=[Chunk("ok")])
    adapter = GeminiLLM(
        api_key="test-key",
        thinking_budget=None,
        client=FakeClient(models=models),
    )

    assert collect(adapter) == ["ok"]
    assert models.calls[0]["config"].thinking_config is None


def test_owned_client_gets_api_key_and_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}
    models = FakeModels(chunks=[Chunk("ok")])

    def create_client(**kwargs: Any) -> FakeClient:
        captured.update(kwargs)
        return FakeClient(models=models)

    monkeypatch.setattr("app.gemini_llm.genai.Client", create_client)

    adapter = GeminiLLM(api_key="secret-key", timeout_seconds=12.5)

    assert captured["api_key"] == "secret-key"
    assert captured["http_options"].timeout == 12_500
    asyncio.run(adapter.aclose())
    assert adapter._client.aio.closed is True  # noqa: SLF001 - closing owned resources


def test_transport_read_error_is_wrapped_in_unavailable() -> None:
    class ReadError(Exception):
        pass

    models = FakeModels(error=ReadError("connection reset"))
    adapter = GeminiLLM(api_key="test-key", client=FakeClient(models=models))

    with pytest.raises(LLMUnavailable):
        collect(adapter)


def test_material_text_is_kept_outside_the_4000_character_lecture_limit() -> None:
    materials_text = "Слайд про обучение с учителем. " * 20
    context = "x" * 5000 + "\n\nСлайды лекции:\n" + materials_text

    prompt = build_prompt("Вопрос?", context, "стенограмма")

    assert "x" * 4000 in prompt
    assert "x" * 4001 not in prompt
    assert "Слайды лекции:" in prompt
    assert materials_text.strip() in prompt
