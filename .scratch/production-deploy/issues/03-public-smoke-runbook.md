# 03: Публичный smoke и финальный runbook

**What to build:** Появляется CLI-команда, которая проверяет публичный `https://sotto.xjoyken.dev`: health-check по HTTPS и полный WebSocket-цикл `session.start → session.started → session.stop → session.ended`. Команда умеет проходить Cloudflare Access через service token. README/runbook связывают автоматические проверки с ручным чеклистом из спеки.

**Blocked by:** 02 (Oracle и Cloudflare deployment artifacts).

**Status:** done

- [x] `npm run smoke:public -- --base-url https://sotto.xjoyken.dev` проверяет `/api/health`.
- [x] Smoke устанавливает `wss://…/ws`, проходит старт/стоп сессии и печатает задержки.
- [x] Поддерживаются `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET` для Cloudflare Access.
- [x] Ошибки сети, HTTP и WebSocket дают понятный ненулевой exit code.
- [x] README содержит команду и ссылку на ручной чеклист.
- [x] Локальные тесты и lint/typecheck остаются зелёными.


## Comments

- 2026-11-08: Реализовано в ветке `ticket/prod-03-public-smoke`.
- Добавлена команда `npm run smoke:public -- --base-url https://sotto.xjoyken.dev`: проверяет `/api/health`, затем `wss://…/ws` с циклом `session.start → session.started → session.stop → session.ended`.
- Cloudflare Access поддерживается через `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET`; при отсутствии токена и включённом Access команда подсказывает создать service token.
- Ошибки HTTP/WebSocket/URL дают понятный ненулевой exit code; секреты не печатаются.
- Чистые helpers URL/заголовков покрыты тестами; локальный успешный прогон: health 2 мс, WebSocket round-trip 2 мс.
- README и `deploy/README.md` обновлены командой и ссылкой на ручной чеклист.
- 2026-11-08 (review fixes): smoke больше не следует за Access-редиректом, поэтому при отсутствии service token показывает подсказку, а не «non-JSON content». В runbook добавлено, что service token должен быть разрешён отдельной `Service Auth` policy. README ссылается на ручной чеклист.
