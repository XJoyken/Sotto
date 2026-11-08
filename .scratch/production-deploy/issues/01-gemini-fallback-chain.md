# 01: Fallback-цепочка Gemini

**What to build:** Если `gemini-3.8-flash` упирается в суточный лимит, отвечает 5xx или таймаутит до первого токена, ответ автоматически продолжается на `gemini-3.6-flash`, затем на `gemini-3.5-flash-lite`. Если все модели недоступны, пользователь получает существующую recoverable-ошибку `llm_failed`. Контракт WebSocket и UI не меняются.

**Blocked by:** None (can start immediately).

**Status:** done

- [x] `GEMINI_MODEL` по умолчанию `gemini-3.8-flash`, `GEMINI_FALLBACK_MODELS` — `gemini-3.6-flash,gemini-3.5-flash-lite`.
- [x] Fallback срабатывает на 429, 5xx и таймаут до первого токена; после первого токена модель не меняется.
- [x] 400/401/403/404 не запускают fallback, а дают понятную ошибку.
- [x] `gemini-3.5-flash-lite` не получает `thinking_config`; 3.8/3.6 получают `thinking_budget=0`.
- [x] Логи содержат фактически ответившую модель и причину переключения, без текста ответа.
- [x] Юнит-тесты покрывают успех, 429, 5xx, таймаут, ошибку после первой дельты, полный отказ и порядок моделей.
- [x] WebSocket-тест подтверждает ответ через fallback-цепочку и `llm_failed`, если все модели упали.
- [x] README и `.env.example` описывают новую цепочку и переменные.


## Comments

- 2026-11-08: Реализовано в ветке `ticket/prod-01-gemini-fallback`.
- `FallbackLLM` реализует существующий `LLMProvider` и переключает модели только до первой дельты; после первой дельты ошибка не перезапускает ответ.
- Ошибки разделены: `LLMRateLimited` (429), `LLMUnavailable` (5xx/таймаут/сеть), `LLMError` (400/401/403/404 и прочее). Fallback идёт только на первые две категории.
- `gemini-3.5-flash-lite` создаётся с `thinking_budget=None`; 3.8/3.6 — с `thinking_budget=0`.
- Конфиг: `GEMINI_MODEL=gemini-3.8-flash`, `GEMINI_FALLBACK_MODELS=gemini-3.6-flash,gemini-3.5-flash-lite`; список парсится, дедуплицируется и может быть пустым.
- Логи: `llm fallback ... reason=...`, `llm model selected ... model=...`, финальный `answer stream ... model=<фактическая модель>`; текст ответа не пишется.
- Живая проверка: 3.8 упал в `LLMUnavailable`, цепочка переключилась на 3.6, ответ 506 символов. Юнит- и WebSocket-тесты покрывают успех, 429, 5xx/timeout, ошибку после первой дельты, полный отказ и порядок моделей.
- 2026-11-08 (review fixes): метаданные выбранной модели и число fallback теперь живут в per-answer `FallbackStream`, а не в общем адаптере — параллельные сессии больше не перезаписывают модель друг друга. Финальный лог содержит `model=<фактическая>` и `fallbacks=N`. Расширена классификация transport-ошибок (`ReadError`, `RemoteProtocolError`, `WriteError`, connect/timeout). `DEFAULT_MODEL` синхронизирован с 3.8.
