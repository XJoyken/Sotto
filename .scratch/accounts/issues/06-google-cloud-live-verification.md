# 06: Google Cloud OAuth и живая проверка входа

**What to build:** Одноразовая настройка Google Cloud и живая проверка всей цепочки. Владелец создаёт OAuth client, добавляет redirect URIs и test users, кладёт client ID, client secret, session secret и путь SQLite в рабочее окружение. После перезапуска API живой вход через Google создаёт пользователя, а лекция, выход, повторный вход, чужой браузер и тарифы проверяются на реальном сайте.

**Blocked by:** 05.

**Status:** ready-for-human

- [ ] В Google Cloud создан проект и OAuth consent screen в режиме Testing.
- [ ] Создан OAuth Client ID типа Web application.
- [ ] Добавлены redirect URIs `https://sotto.xjoyken.dev/api/auth/google/callback` и `http://localhost:8080/api/auth/google/callback`.
- [ ] В Test users добавлены владелец и пилотные студенты.
- [ ] `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `SESSION_SECRET`, `SESSION_COOKIE_SECURE=true` и `SQLITE_PATH` лежат в env с правами 0600; значения не печатались в чат.
- [ ] API перезапущен, `/api/auth/config` возвращает `google: true`.
- [ ] Живой вход через Google создаёт строку пользователя в SQLite и ставит HttpOnly cookie.
- [ ] `/api/auth/me` возвращает профиль, выход очищает сессию, повторный вход возвращает того же пользователя.
- [ ] Владелец после выхода и повторного входа восстанавливает лекцию в течение TTL.
- [ ] Другой пользователь на том же браузере не открывает чужую лекцию и получает новую сессию.
- [ ] `/subscriptions` открывается без входа, оплата гостя ведёт на `/login?next=/subscriptions`, оплата вошедшего показывает «Оплата скоро».
- [ ] Android Chrome и десктоп проходят проверку, консоль без ошибок.
- [ ] Публичный smoke проходит, rollback описан.

## Comments

- 2026-11-12: Код готов, fake OAuth и API-тесты зелёные. Остался внешний шаг: создать Google Cloud OAuth client, добавить redirect URIs и test users, затем положить credentials в env и проверить живой вход.
- 2026-11-12: Добавлен `scripts/setup-google-oauth.sh`. Wizard открывает Google Cloud, ведёт по consent screen и OAuth client, скрыто принимает client secret, пишет env, перезапускает API и проверяет `/api/auth/config`. Живой вход и test users остаются за человеком.
