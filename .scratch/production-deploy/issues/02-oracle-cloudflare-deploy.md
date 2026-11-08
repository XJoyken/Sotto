# 02: Oracle и Cloudflare deployment artifacts

**What to build:** В репозитории появляются воспроизводимые артефакты для запуска приложения на Oracle Always Free за Cloudflare Tunnel на `sotto.xjoyken.dev`: Caddyfile, systemd unit, пример ingress для cloudflared, пример env-файла, deploy/update-скрипт и runbook. Наружу открыт только SSH; TLS и Access — на Cloudflare.

**Blocked by:** 01 (Fallback-цепочка Gemini).

**Status:** done

- [x] Caddy отдаёт SPA и проксирует `/api/*` и `/ws*` в Uvicorn на `127.0.0.1:8000`.
- [x] systemd unit запускает API из `/opt/sotto`, читает `/etc/sotto/sotto.env`, перезапускается после падения.
- [x] Пример cloudflared ingress направляет `sotto.xjoyken.dev` на `http://localhost:8080`.
- [x] `deploy.sh` выполняет обновление кода, зависимостей и перезапуск без секретов в репозитории.
- [x] Runbook описывает Oracle VM, установку пакетов, Cloudflare Tunnel, Access, обновление, rollback и аварийный запуск на ПК.
- [x] `.env.example`/README содержат production-переменные, включая `ALLOWED_ORIGINS=https://sotto.xjoyken.dev`.
- [x] `bash -n deploy/deploy.sh` и существующие проверки проходят.


## Comments

- 2026-11-08: Реализовано в ветке `ticket/prod-02-oracle-cloudflare`.
- Добавлены `deploy/Caddyfile`, `deploy/sotto-api.service`, `deploy/cloudflared.yml`, `deploy/sotto.env.example`, `deploy/deploy.sh` и полный runbook `deploy/README.md`.
- Caddy слушает только `:8080`, отдаёт `apps/web/dist` и проксирует `/api/*` и `/ws*` в Uvicorn; Cloudflare Tunnel подключается к localhost, поэтому 80/443 на Oracle не открываются.
- systemd unit читает `/etc/sotto/sotto.env`, запускает Uvicorn на `127.0.0.1:8000`, перезапускается после падения и использует базовое ограничение привилегий.
- Runbook покрывает Oracle VM, пакеты, пользователя `sotto`, сборку, env, Caddy, named tunnel, Cloudflare Access, firewall, обновление, rollback, PC fallback и troubleshooting.
- `deploy.sh` не содержит секретов; `bash -n deploy/deploy.sh` проходит. Проверка `caddy validate` и `systemd-analyze` выполняется на сервере, потому что локально Caddy/systemd нет.
- 2026-11-08 (review fixes): Caddy слушает именно `127.0.0.1:8080`; cloudflared ходит на `127.0.0.1`, а не на localhost. `deploy.sh` принимает ветку аргументом/через `BRANCH` и больше не перезагружает Caddy на каждом деплое — только при `RELOAD_CADDY=1`. Runbook обновлён.
