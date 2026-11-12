# 05: Документация, env и деплой аккаунтов

**What to build:** Проект документирует аккаунты, Google-вход, SQLite, владение лекционными сессиями и тарифы. Env-пример и деплой-ранбук содержат все новые переменные, redirect URIs, путь базы и временную роль Cloudflare Access. Секреты не попадают в git.

**Blocked by:** 03, 04.

**Status:** done

- [x] `PRODUCT.md` описывает пользователей, вход через Google, тарифы Free/Pro/Team/Group, владение лекционной сессией и временный Cloudflare Access.
- [x] `README.md` описывает auth-маршруты, страницы `/login` и `/subscriptions`, SQLite, cookie, переменные окружения и тестовые fake-провайдеры.
- [x] `deploy/README.md` содержит шаги Google OAuth, redirect URIs, SQLite-путь, `SESSION_SECRET`, `SESSION_COOKIE_SECURE` и проверку на Mac и Oracle.
- [x] `deploy/sotto.env.example` содержит плейсхолдеры новых переменных без реальных секретов.
- [x] `.gitignore` игнорирует каталог локальной базы, `*.db-wal` и `*.db-shm`.
- [x] Документация объясняет, что SQLite заменяется на Postgres через `UserStore`, и что лекционные сессии остаются in-memory.
- [x] Ни один секрет, client secret или session secret не попал в git.
- [x] Lint, typecheck, тесты и build зелёные.

## Comments

- 2026-11-12: Реализовано. Обновлены `PRODUCT.md`, `README.md`, `deploy/README.md`, оба env-примера и `.gitignore`. Описаны Google OAuth, SQLite, cookie, redirect URIs, session ownership, Postgres-путь и auth gate в public smoke. Секреты не коммитились. API 210 тестов, web 200, lint/typecheck/build зелёные.
