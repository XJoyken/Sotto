"""Gemini answer adapter built on the official google-genai SDK."""

from collections.abc import AsyncIterator, Sequence
from typing import Any

from google import genai
from google.genai import errors, types

from app.llm import LLMError, LLMImage, LLMRateLimited, LLMUnavailable

MAX_LECTURE_CONTEXT_CHARS = 4000
DEFAULT_MODEL = "gemini-3.8-flash"
MATERIALS_PROMPT_HEADER = "Слайды лекции:"

SYSTEM_INSTRUCTION = (
    "Ты ассистент на лекции. В тексте вопроса найди сам вопрос и ответь именно на него. "
    "Если вопросов несколько, ответь на каждый отдельным пунктом и пронумеруй пункты. "
    "Вопросы-дубли объедини в один пункт с пометкой «относится к обоим». "
    "Никогда не отказывайся отвечать и не пиши, что не хватает контекста или данных: "
    "отвечай всегда. "
    "Никогда не пересказывай лекцию и не пиши конспект: ответ должен решать вопрос студента. "
    "Отвечай кратко, в 3–6 предложениях, на языке вопроса. "
    "Сначала опирайся на контекст лекции и стенограмму. Если данных лекции не хватает, начни "
    "ответ ровно со строки «НЕТ ДАННЫХ ЛЕКЦИИ:» и затем дай общий ответ. Если в пачке ни один "
    "вопрос не покрыт лекцией, поставь маркер в начале всего ответа; в смешанной пачке помечай "
    "пункты без данных лекции словами «общие знания». Не выдумывай ссылки на "
    "слайды, номера страниц, цитаты и источники."
)


def build_prompt(question: str, lecture_context: str, transcript_excerpt: str) -> str:
    context = lecture_context.strip()
    materials_text = ""
    marker = f"\n\n{MATERIALS_PROMPT_HEADER}\n"
    if marker in context:
        context, materials_text = context.split(marker, 1)
        materials_text = materials_text.strip()
    context = context.strip()[:MAX_LECTURE_CONTEXT_CHARS]
    transcript = transcript_excerpt.strip()
    materials_block = (
        f"{MATERIALS_PROMPT_HEADER}\n{materials_text}\n\n" if materials_text else ""
    )
    return (
        "Контекст лекции:\n"
        f"{context or 'Контекст лекции не указан.'}\n\n"
        f"{materials_block}"
        "Последние 10 минут стенограммы:\n"
        f"{transcript or 'Стенограмма пока пуста.'}\n\n"
        "Вопрос студента:\n"
        f"{question.strip()}"
    )


def build_contents(
    question: str,
    lecture_context: str,
    transcript_excerpt: str,
    images: Sequence[LLMImage] = (),
) -> str | list[str | types.Part]:
    prompt = build_prompt(question, lecture_context, transcript_excerpt)
    if not images:
        return prompt
    return [
        prompt,
        *(
            types.Part.from_bytes(data=image.data, mime_type=image.mime)
            for image in images
        ),
    ]


class GeminiLLM:
    """Streams Gemini answers through the official asynchronous SDK client."""

    provider_name = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        model: str = DEFAULT_MODEL,
        timeout_seconds: float = 60.0,
        thinking_budget: int | None = 0,
        client: Any | None = None,
    ) -> None:
        self.model = model
        self.thinking_budget = thinking_budget
        self._owns_client = client is None
        if client is None:
            self._client: Any = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(timeout=int(timeout_seconds * 1000)),
            )
        else:
            self._client = client

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aio.aclose()

    def stream_answer(
        self,
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
        images: Sequence[LLMImage] = (),
    ) -> AsyncIterator[str]:
        return self._stream(question, lecture_context, transcript_excerpt, images)

    async def _stream(
        self,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
        images: Sequence[LLMImage],
    ) -> AsyncIterator[str]:
        try:
            stream = await self._client.aio.models.generate_content_stream(
                model=self.model,
                contents=build_contents(
                    question, lecture_context, transcript_excerpt, images
                ),
                config=self._generate_config(),
            )
            async for chunk in stream:
                text = chunk.text
                if text:
                    yield text
        except Exception as exc:
            raise _provider_error(exc) from exc

    def _generate_config(self) -> types.GenerateContentConfig:
        if self.thinking_budget is None:
            return types.GenerateContentConfig(
                system_instruction=SYSTEM_INSTRUCTION,
                temperature=0.3,
            )
        return types.GenerateContentConfig(
            system_instruction=SYSTEM_INSTRUCTION,
            temperature=0.3,
            thinking_config=types.ThinkingConfig(thinking_budget=self.thinking_budget),
        )


def _provider_error(exc: Exception) -> LLMError:
    if isinstance(exc, errors.ClientError) and getattr(exc, "code", None) == 429:
        return LLMRateLimited("Gemini rate limit reached")
    if isinstance(exc, errors.ServerError) or _is_transient_connection_error(exc):
        return LLMUnavailable("Gemini is temporarily unavailable")
    return LLMError("Gemini answer request failed")


def _is_transient_connection_error(exc: Exception) -> bool:
    name = type(exc).__name__.lower()
    transient_markers = (
        "timeout",
        "connect",
        "network",
        "readerror",
        "writeerror",
        "remoteprotocol",
        "transport",
    )
    return isinstance(exc, TimeoutError) or any(marker in name for marker in transient_markers)
