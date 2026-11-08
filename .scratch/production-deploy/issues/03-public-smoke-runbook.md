# 03: Публичный smoke и финальный runbook

**What to build:** Появляется CLI-команда, которая проверяет публичный `https://sotto.xjoyken.dev`: health-check по HTTPS и полный WebSocket-цикл `session.start → session.started → session.stop → session.ended`. Команда умеет проходить Cloudflare Access через service token. README/runbook связывают автоматические проверки с ручным чеклистом из спеки.

**Blocked by:** 02 (Oracle и Cloudflare deployment artifacts).

**Status:** ready-for-agent

- [ ] `npm run smoke:public -- --base-url https://sotto.xjoyken.dev` проверяет `/api/health`.
- [ ] Smoke устанавливает `wss://…/ws`, проходит старт/стоп сессии и печатает задержки.
- [ ] Поддерживаются `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET` для Cloudflare Access.
- [ ] Ошибки сети, HTTP и WebSocket дают понятный ненулевой exit code.
- [ ] README содержит команду и ссылку на ручной чеклист.
- [ ] Локальные тесты и lint/typecheck остаются зелёными.
