# 02: Oracle и Cloudflare deployment artifacts

**What to build:** В репозитории появляются воспроизводимые артефакты для запуска приложения на Oracle Always Free за Cloudflare Tunnel на `sotto.xjoyken.dev`: Caddyfile, systemd unit, пример ingress для cloudflared, пример env-файла, deploy/update-скрипт и runbook. Наружу открыт только SSH; TLS и Access — на Cloudflare.

**Blocked by:** 01 (Fallback-цепочка Gemini).

**Status:** ready-for-agent

- [ ] Caddy отдаёт SPA и проксирует `/api/*` и `/ws*` в Uvicorn на `127.0.0.1:8000`.
- [ ] systemd unit запускает API из `/opt/sotto`, читает `/etc/sotto/sotto.env`, перезапускается после падения.
- [ ] Пример cloudflared ingress направляет `sotto.xjoyken.dev` на `http://localhost:8080`.
- [ ] `deploy.sh` выполняет обновление кода, зависимостей и перезапуск без секретов в репозитории.
- [ ] Runbook описывает Oracle VM, установку пакетов, Cloudflare Tunnel, Access, обновление, rollback и аварийный запуск на ПК.
- [ ] `.env.example`/README содержат production-переменные, включая `ALLOWED_ORIGINS=https://sotto.xjoyken.dev`.
- [ ] `bash -n deploy/deploy.sh` и существующие проверки проходят.
