# 01: Аккаунты, Google-вход и пользователи в SQLite

**What to build:** Рабочий auth-бэкенд. Пользователь проходит Google OAuth, создаётся или обновляется в SQLite, получает подписанную HttpOnly cookie и видит свой публичный профиль через `/api/auth/me`. Выход очищает сессию входа. Если Google credentials не заданы, приложение не падает, а честно сообщает `google: false`.

**Blocked by:** None.

**Status:** ready-for-agent

- [ ] Таблица `users` создаётся лениво. Импорт приложения и сбор тестов не создают файл базы.
- [ ] `UserStore` умеет `get` и `upsert_google_user`; повторный вход обновляет email, имя, аватар и `last_login_at`, но сохраняет `id`, тариф и срок подписки.
- [ ] SQLite-адаптер использует WAL, `busy_timeout`, один connection под замком и права 0600 на файл. В тестах используется `:memory:`.
- [ ] `GET /api/auth/config` публичный и возвращает `{ "google": true | false }`.
- [ ] `GET /api/auth/google/login` с безопасным `next` перенаправляет в Google, сохраняет `next` в сессии входа и не принимает внешние URL.
- [ ] `GET /api/auth/google/callback` с fake identity создаёт пользователя, ставит cookie, перенаправляет на сохранённый `next` или `/`.
- [ ] `GET /api/auth/me` возвращает публичный профиль без Google `sub`: id, email, name, pictureUrl, tariff, subscriptionExpiresAt, createdAt.
- [ ] `POST /api/auth/logout` очищает сессию входа, после него `/me` отвечает 401.
- [ ] Cookie HttpOnly, SameSite=Lax, срок по умолчанию 30 дней, Secure включается настройкой.
- [ ] Ошибка OAuth и отсутствие credentials ведут на `/login?error=oauth` и `/login?error=not_configured`.
- [ ] `create_app` принимает `user_store`, `current_user_provider` и `google_oauth`; production использует реальные адаптеры, тесты fake.
- [ ] Auth-тесты идут через `TestClient` с fake OAuth и in-memory SQLite, без сети.
- [ ] Тесты проверяют конфиг, login, callback, `/me`, logout, повторный вход, безопасный и небезопасный `next`, cookie-атрибуты и отсутствие credentials.
