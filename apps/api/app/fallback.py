"""Ordered LLM fallback chain behind the existing provider seam."""

import logging
from collections.abc import AsyncIterator, Sequence

from app.llm import LLMError, LLMProvider, LLMRateLimited, LLMUnavailable

logger = logging.getLogger(__name__)

FALLBACK_ERRORS = (LLMRateLimited, LLMUnavailable)


class FallbackLLM:
    """Try providers in order, but never restart an answer after its first delta."""

    provider_name = "fallback"

    def __init__(self, providers: Sequence[LLMProvider]) -> None:
        if not providers:
            raise ValueError("FallbackLLM needs at least one provider")
        self._providers = tuple(providers)
        self.model = " -> ".join(provider.model for provider in self._providers)
        self.last_used_model: str | None = None

    @property
    def providers(self) -> tuple[LLMProvider, ...]:
        return self._providers

    def stream_answer(
        self,
        *,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
    ) -> AsyncIterator[str]:
        return self._stream(question, lecture_context, transcript_excerpt)

    async def _stream(
        self,
        question: str,
        lecture_context: str,
        transcript_excerpt: str,
    ) -> AsyncIterator[str]:
        self.last_used_model = None
        last_error: LLMError | None = None

        for index, provider in enumerate(self._providers):
            yielded = False
            try:
                async for delta in provider.stream_answer(
                    question=question,
                    lecture_context=lecture_context,
                    transcript_excerpt=transcript_excerpt,
                ):
                    if not delta:
                        continue
                    if not yielded:
                        self.last_used_model = provider.model
                        logger.info(
                            "llm model selected provider=%s model=%s chain=%s",
                            provider.provider_name,
                            provider.model,
                            self.model,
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
                continue
            except LLMError:
                raise

        raise last_error or LLMError("No LLM provider produced an answer")

    async def aclose(self) -> None:
        for provider in self._providers:
            await provider.aclose()
