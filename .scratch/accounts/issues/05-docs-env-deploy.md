# 05: Документация, env и деплой аккаунтов

**What to build:** Проект документирует аккаунты, Google-вход, SQLite, владение лекционными сессиями и тарифы. Env-пример и деплой-ранбук содержат все новые переменные, redirect URIs, путь базы и временную роль Cloudflare Access. Секреты не попадают в git.

**Blocked by:** 03, 04.

**Status:** ready-for-agent

- [ ] `PRODUCT.md` описывает пользователей, вход через Google, тарифы Free/Pro/Team/Group, владение лекционной сессией и временный Cloudflare Access.
- [ ] `README.md` описывает auth-маршруты, страницы `/login` и `/subscriptions`, SQLite, cookie, переменные окружения и тестовые fake-провайдеры.
- [ ] `deploy/README.md` содержит шаги Google OAuth, redirect URIs, SQLite-путь, `SESSION_SECRET`, `SESSION_COOKIE_SECURE` и проверку на Mac и Oracle.
- [ ] `deploy/sotto.env.example` содержит плейсхолдеры новых переменных без реальных секретов.
- [ ] `.gitignore` игнорирует каталог локальной базы, `*.db-wal` и `*.db-shm`.
- [ ] Документация объясняет, что SQLite заменяется на Postgres через `UserStore`, и что лекционные сессии остаются in-memory.
- [ ] Ни один секрет, client secret или session secret не попал в git.
- [ ] Lint, typecheck, тесты и build зелёные.
