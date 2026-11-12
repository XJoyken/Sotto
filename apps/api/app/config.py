"""Environment-backed settings and provider selection."""

from pathlib import Path
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.asr import ASRProvider, FakeASR
from app.fallback import FallbackLLM
from app.gemini_llm import GeminiLLM
from app.groq_asr import GroqASR
from app.llm import FakeLLM, LLMProvider

NO_THINKING_MODELS = frozenset({"gemini-3.5-flash-lite"})

REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    """Application settings; every value can be set through the environment or ``.env``."""

    model_config = SettingsConfigDict(
        env_file=REPO_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    asr_provider: Literal["fake", "groq"] = "fake"
    groq_api_key: SecretStr | None = None
    groq_model: str = "whisper-large-v3-turbo"
    groq_base_url: str = "https://api.groq.com/openai/v1"
    groq_timeout_seconds: float = 60.0

    llm_provider: Literal["fake", "gemini"] = "fake"
    gemini_api_key: SecretStr | None = None
    gemini_model: str = "gemini-3.8-flash"
    gemini_fallback_models: str = "gemini-3.6-flash,gemini-3.5-flash-lite"
    gemini_timeout_seconds: float = 10.0

    allowed_origins: str = (
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:8080,http://127.0.0.1:8080"
    )

    google_client_id: str | None = None
    google_client_secret: SecretStr | None = None
    google_redirect_uri: str = "http://localhost:8080/api/auth/google/callback"
    session_secret: SecretStr = SecretStr("sotto-dev-session-secret-change-me")
    session_cookie_secure: bool = False
    session_max_age_seconds: int = 30 * 24 * 60 * 60
    sqlite_path: str = "data/sotto.db"

    log_level: str = "INFO"
    log_transcript: bool = False

    @property
    def allowed_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.allowed_origins.split(",") if origin.strip()]


def build_asr_provider(settings: Settings) -> ASRProvider:
    """Resolve the configured ASR provider, failing early on missing credentials."""

    if settings.asr_provider == "fake":
        return FakeASR()

    api_key = settings.groq_api_key.get_secret_value().strip() if settings.groq_api_key else ""
    if not api_key:
        raise RuntimeError(
            "ASR_PROVIDER=groq requires GROQ_API_KEY. "
            "Set GROQ_API_KEY in the environment or in the repository .env file."
        )

    return GroqASR(
        api_key=api_key,
        model=settings.groq_model,
        base_url=settings.groq_base_url,
        timeout_seconds=settings.groq_timeout_seconds,
    )


def build_llm_provider(settings: Settings) -> LLMProvider:
    """Resolve the configured answer provider, failing early on missing credentials."""

    if settings.llm_provider == "fake":
        return FakeLLM()

    api_key = settings.gemini_api_key.get_secret_value().strip() if settings.gemini_api_key else ""
    if not api_key:
        raise RuntimeError(
            "LLM_PROVIDER=gemini requires GEMINI_API_KEY. "
            "Set GEMINI_API_KEY in the environment or in the repository .env file."
        )

    models = list(
        dict.fromkeys(
            model.strip()
            for model in [
                settings.gemini_model,
                *settings.gemini_fallback_models.split(","),
            ]
            if model.strip()
        )
    )
    providers: list[LLMProvider] = [
        GeminiLLM(
            api_key=api_key,
            model=model,
            timeout_seconds=settings.gemini_timeout_seconds,
            thinking_budget=None if model in NO_THINKING_MODELS else 0,
        )
        for model in models
    ]
    return FallbackLLM(providers)
