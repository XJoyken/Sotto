"""Ordered LLM fallback chain behind the existing provider seam."""

import logging
from collections.abc import AsyncIterator, Sequence

from app.llm import LLMError, LLMImage, LLMProvider, LLMRateLimited, LLMUnavailable

logger = logging.getLogger(__name__)

FALLBACK_ERRORS = (LLMRateLimited, LLMUnavailable)


class FallbackStream:
    """Per-answer iterator that keeps model metadata out of shared adapter state."""

    def __init__(
        self,
        providers: Sequence[LLMProvider],
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
        images: Sequence[LLMImage] = (),
    ) -> None:
        self._providers = tuple(providers)
        self._question = question
        self._lecture_context = lecture_context
        self._transcript_excerpt = transcript_excerpt
        self._images = tuple(images)
        self._iterator = self._run()
        self.model_used: str | None = None
        self.fallback_count = 0

    def __aiter__(self) -> "FallbackStream":
        return self

    async def __anext__(self) -> str:
        return await self._iterator.__anext__()

    async def _run(self) -> AsyncIterator[str]:
        chain = " -> ".join(provider.model for provider in self._providers)
        last_error: LLMError | None = None

        for index, provider in enumerate(self._providers):
            yielded = False
            try:
                async for delta in provider.stream_answer(
                    question=self._question,
                    lecture_context=self._lecture_context,
                    transcript_excerpt=self._transcript_excerpt,
                    images=self._images,
                ):
                    if not delta:
                        continue
                    if not yielded:
                        self.model_used = provider.model
                        logger.info(
                            "llm model selected provider=%s model=%s chain=%s",
                            provider.provider_name,
                            provider.model,
                            chain,
                        )
                    yielded = True
                    yield delta
                return
            except FALLBACK_ERRORS as exc:
                if yielded:
                    raise LLMError(
                        "LLM stream failed after the first token; not restarting"
                    ) from exc
                last_error = exc
                self.fallback_count += 1
                next_model = (
                    self._providers[index + 1].model if index + 1 < len(self._providers) else None
                )
                logger.warning(
                    "llm fallback provider=%s model=%s next=%s reason=%s",
                    provider.provider_name,
                    provider.model,
                    next_model,
                    type(exc).__name__,
                )

        raise last_error or LLMError("No LLM provider produced an answer")


class FallbackLLM:
    """Try providers in order, but never restart an answer after its first delta."""

    provider_name = "fallback"

    def __init__(self, providers: Sequence[LLMProvider]) -> None:
        if not providers:
            raise ValueError("FallbackLLM needs at least one provider")
        self._providers = tuple(providers)
        self.model = " -> ".join(provider.model for provider in self._providers)

    @property
    def providers(self) -> tuple[LLMProvider, ...]:
        return self._providers

    def stream_answer(
        self,
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
        images: Sequence[LLMImage] = (),
    ) -> FallbackStream:
        return FallbackStream(
            self._providers,
            question=question,
            lecture_context=lecture_context,
            transcript_excerpt=transcript_excerpt,
            images=images,
        )

    async def aclose(self) -> None:
        for provider in self._providers:
            await provider.aclose()
