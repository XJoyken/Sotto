"""Provider selection from environment settings."""

import asyncio

import pytest
from pydantic import SecretStr

from app.asr import FakeASR
from app.config import Settings, build_asr_provider, build_llm_provider
from app.fallback import FallbackLLM
from app.gemini_llm import GeminiLLM
from app.groq_asr import GroqASR
from app.llm import FakeLLM


def test_default_provider_is_the_fake() -> None:
    settings = Settings(asr_provider="fake", groq_api_key=None)

    provider = build_asr_provider(settings)

    assert isinstance(provider, FakeASR)


def test_groq_without_a_key_fails_with_a_clear_message() -> None:
    settings = Settings(asr_provider="groq", groq_api_key=None)

    with pytest.raises(RuntimeError, match="GROQ_API_KEY"):
        build_asr_provider(settings)


def test_groq_with_a_key_builds_the_adapter() -> None:
    settings = Settings(
        asr_provider="groq",
        groq_api_key=SecretStr("test-key"),
        groq_model="whisper-large-v3-turbo",
    )

    provider = build_asr_provider(settings)

    assert isinstance(provider, GroqASR)
    assert provider.provider_name == "groq"
    assert provider.model == "whisper-large-v3-turbo"
    asyncio.run(provider.aclose())


def test_provider_comes_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ASR_PROVIDER", "groq")
    monkeypatch.setenv("GROQ_API_KEY", "env-key")

    settings = Settings()
    provider = build_asr_provider(settings)

    assert isinstance(provider, GroqASR)
    asyncio.run(provider.aclose())


def test_default_llm_is_the_fake() -> None:
    settings = Settings(llm_provider="fake", gemini_api_key=None)

    provider = build_llm_provider(settings)

    assert isinstance(provider, FakeLLM)


def test_gemini_without_a_key_fails_with_a_clear_message() -> None:
    settings = Settings(llm_provider="gemini", gemini_api_key=None)

    with pytest.raises(RuntimeError, match="GEMINI_API_KEY"):
        build_llm_provider(settings)


def test_gemini_with_a_key_builds_the_fallback_chain() -> None:
    settings = Settings(
        llm_provider="gemini",
        gemini_api_key=SecretStr("test-key"),
        gemini_model="gemini-3.8-flash",
    )

    provider = build_llm_provider(settings)

    assert isinstance(provider, FallbackLLM)
    assert provider.provider_name == "fallback"
    assert [item.model for item in provider.providers] == [
        "gemini-3.8-flash",
        "gemini-3.6-flash",
        "gemini-3.5-flash-lite",
    ]
    first, second, third = provider.providers
    assert isinstance(first, GeminiLLM)
    assert isinstance(second, GeminiLLM)
    assert isinstance(third, GeminiLLM)
    assert first.thinking_budget == 0
    assert second.thinking_budget == 0
    assert third.thinking_budget is None
    asyncio.run(provider.aclose())


def test_gemini_fallback_models_are_configurable_and_deduplicated() -> None:
    settings = Settings(
        llm_provider="gemini",
        gemini_api_key=SecretStr("test-key"),
        gemini_model="primary",
        gemini_fallback_models=" fallback-a, primary, fallback-b ,,",
    )

    provider = build_llm_provider(settings)

    assert isinstance(provider, FallbackLLM)
    assert [item.model for item in provider.providers] == [
        "primary",
        "fallback-a",
        "fallback-b",
    ]
    asyncio.run(provider.aclose())


def test_gemini_can_run_without_fallbacks() -> None:
    settings = Settings(
        llm_provider="gemini",
        gemini_api_key=SecretStr("test-key"),
        gemini_model="primary",
        gemini_fallback_models="",
    )

    provider = build_llm_provider(settings)

    assert isinstance(provider, FallbackLLM)
    assert [item.model for item in provider.providers] == ["primary"]
    asyncio.run(provider.aclose())
