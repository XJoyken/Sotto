# 01: Fallback-цепочка Gemini

**What to build:** Если `gemini-3.8-flash` упирается в суточный лимит, отвечает 5xx или таймаутит до первого токена, ответ автоматически продолжается на `gemini-3.6-flash`, затем на `gemini-3.5-flash-lite`. Если все модели недоступны, пользователь получает существующую recoverable-ошибку `llm_failed`. Контракт WebSocket и UI не меняются.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] `GEMINI_MODEL` по умолчанию `gemini-3.8-flash`, `GEMINI_FALLBACK_MODELS` — `gemini-3.6-flash,gemini-3.5-flash-lite`.
- [ ] Fallback срабатывает на 429, 5xx и таймаут до первого токена; после первого токена модель не меняется.
- [ ] 400/401/403/404 не запускают fallback, а дают понятную ошибку.
- [ ] `gemini-3.5-flash-lite` не получает `thinking_config`; 3.8/3.6 получают `thinking_budget=0`.
- [ ] Логи содержат фактически ответившую модель и причину переключения, без текста ответа.
- [ ] Юнит-тесты покрывают успех, 429, 5xx, таймаут, ошибку после первой дельты, полный отказ и порядок моделей.
- [ ] WebSocket-тест подтверждает ответ через fallback-цепочку и `llm_failed`, если все модели упали.
- [ ] README и `.env.example` описывают новую цепочку и переменные.
