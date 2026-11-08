"""Smoke-test the Gemini answer adapter with streaming output and timings.

Usage (from the repository root):

    npm run smoke:llm -- --question "Что такое машинное обучение?" \
        --context "Тема лекции: введение в ML"

The command streams the answer to stdout and prints time to first token, total
time and character count. It uses the real Gemini endpoint and therefore needs
``GEMINI_API_KEY``.
"""

import argparse
import asyncio
import sys
from pathlib import Path
from time import perf_counter


async def run(args: argparse.Namespace) -> None:
    apps_api = Path(__file__).resolve().parents[1]
    if str(apps_api) not in sys.path:
        sys.path.insert(0, str(apps_api))

    from app.config import Settings
    from app.gemini_llm import GeminiLLM
    from app.llm import LLMError

    settings = Settings()
    api_key = settings.gemini_api_key.get_secret_value().strip() if settings.gemini_api_key else ""
    if not api_key:
        raise SystemExit(
            "GEMINI_API_KEY is not set. Add it to the environment or the repository .env file."
        )

    adapter = GeminiLLM(
        api_key=api_key,
        model=args.model or settings.gemini_model,
        timeout_seconds=settings.gemini_timeout_seconds,
    )
    started = perf_counter()
    first_token_ms: float | None = None
    chars = 0
    try:
        async for delta in adapter.stream_answer(
            question=args.question,
            lecture_context=args.context,
            transcript_excerpt=args.transcript,
        ):
            if first_token_ms is None:
                first_token_ms = (perf_counter() - started) * 1000
            chars += len(delta)
            print(delta, end="", flush=True)
    except LLMError as exc:
        print(f"\nerror: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
    finally:
        await adapter.aclose()

    print()
    print(
        f"first_token_ms={first_token_ms if first_token_ms is not None else -1:.0f} "
        f"total_ms={(perf_counter() - started) * 1000:.0f} "
        f"chars={chars} model={adapter.model}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Smoke-test the Gemini answer stream.")
    parser.add_argument("--question", required=True, help="Student question")
    parser.add_argument("--context", default="", help="Short lecture context")
    parser.add_argument("--transcript", default="", help="Optional transcript excerpt")
    parser.add_argument("--model", default=None, help="Override GEMINI_MODEL")
    args = parser.parse_args()
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
