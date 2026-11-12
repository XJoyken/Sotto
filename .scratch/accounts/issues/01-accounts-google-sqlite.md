# 01: Аккаунты, Google-вход и пользователи в SQLite

**What to build:** Рабочий auth-бэкенд. Пользователь проходит Google OAuth, создаётся или обновляется в SQLite, получает подписанную HttpOnly cookie и видит свой публичный профиль через `/api/auth/me`. Выход очищает сессию входа. Если Google credentials не заданы, приложение не падает, а честно сообщает `google: false`.

**Blocked by:** None.

**Status:** done

- [x] Таблица `users` создаётся лениво. Импорт приложения и сбор тестов не создают файл базы.
- [x] `UserStore` умеет `get` и `upsert_google_user`; повторный вход обновляет email, имя, аватар и `last_login_at`, но сохраняет `id`, тариф и срок подписки.
- [x] SQLite-адаптер использует WAL, `busy_timeout`, один connection под замком и права 0600 на файл. В тестах используется `:memory:`.
- [x] `GET /api/auth/config` публичный и возвращает `{ "google": true | false }`.
- [x] `GET /api/auth/google/login` с безопасным `next` перенаправляет в Google, сохраняет `next` в сессии входа и не принимает внешние URL.
- [x] `GET /api/auth/google/callback` с fake identity создаёт пользователя, ставит cookie, перенаправляет на сохранённый `next` или `/`.
- [x] `GET /api/auth/me` возвращает публичный профиль без Google `sub`: id, email, name, pictureUrl, tariff, subscriptionExpiresAt, createdAt.
- [x] `POST /api/auth/logout` очищает сессию входа, после него `/me` отвечает 401.
- [x] Cookie HttpOnly, SameSite=Lax, срок по умолчанию 30 дней, Secure включается настройкой.
- [x] Ошибка OAuth и отсутствие credentials ведут на `/login?error=oauth` и `/login?error=not_configured`.
- [x] `create_app` принимает `user_store`, `current_user_provider` и `google_oauth`; production использует реальные адаптеры, тесты fake.
- [x] Auth-тесты идут через `TestClient` с fake OAuth и in-memory SQLite, без сети.
- [x] Тесты проверяют конфиг, login, callback, `/me`, logout, повторный вход, безопасный и небезопасный `next`, cookie-атрибуты и отсутствие credentials.

## Comments

- 2026-11-12: Реализовано. SQLite `users` с lazy-подключением и правами 0600, `UserStore`, Authlib Google OAuth, подписанная HttpOnly cookie, маршруты `/api/auth/config`, `/api/auth/google/login`, `/api/auth/google/callback`, `/api/auth/me`, `/api/auth/logout`. Fake OAuth и in-memory SQLite в тестах. API: 205 тестов, lint и mypy зелёные.
