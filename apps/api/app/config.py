"""Environment-backed settings and provider selection."""

from pathlib import Path
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.asr import ASRProvider, FakeASR
from app.groq_asr import GroqASR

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
