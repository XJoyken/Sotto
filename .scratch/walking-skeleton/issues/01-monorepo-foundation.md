# 01: Каркас монорепо и health-check

**What to build:** Разработчик одной командой поднимает веб-клиент и API, открывает страницу и видит, что API жив. В репозитории появляются два приложения, общие корневые команды, базовые проверки качества и CI. Никакой бизнес-логики, аудио и провайдеров в этом тикете нет — это подготовка швов для следующих срезов.

**Blocked by:** None (can start immediately).

**Status:** done

- [x] Веб-приложение на Vite + React + TypeScript + Tailwind + shadcn/ui собирается и открывается на localhost.
- [x] API на FastAPI + Python 3.13 через `uv` отдаёт health-эндпоинт со статусом и версией.
- [x] Корневая команда `dev` запускает API и веб параллельно; страница показывает статус API, полученный реальным запросом.
- [x] Корневые команды `lint`, `typecheck`, `test`, `build` работают и задокументированы в README.
- [x] Есть хотя бы один backend-тест (health через тестовый клиент) и один frontend-тест (рендер статуса с замоканным fetch); оба проходят.
- [x] GitHub Actions запускает два job на push/PR в `main`: backend (ruff, format check, mypy, pytest) и frontend (eslint, tsc, vitest, build).
- [x] `.env.example` описывает переменные окружения; реальные секреты и `.env` игнорируются git.
- [x] README описывает предварительные требования (Node, `uv`), установку, запуск, тесты и структуру репозитория.
- [x] Системный Python 3.12 не является требованием: `uv` ставит и использует 3.13.

## Comments

- 2026-11-08: Реализовано в ветке `ticket/01-monorepo-foundation`, коммит `e9606b9`; влито в `feat/walking-skeleton` merge-коммитом `eba097a`.
- Стек: Vite 8 + React 19 + TypeScript 5.9 + Tailwind 3.4 + shadcn/ui; FastAPI + Uvicorn на Python 3.13.18 через uv; npm workspaces.
- Проверки на интеграционной ветке: `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`, `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy .`, `uv run pytest` — все зелёные.
- `npm run dev` поднимает API и Vite; `/api/health` отдаёт `{"status":"ok","version":"0.1.0"}` напрямую и через прокси Vite.
- Известное ограничение: `npm audit` показывает 10 moderate advisories в dev-only ESLint-цепочке (`minimatch`); исправления без breaking changes на момент реализации нет.
