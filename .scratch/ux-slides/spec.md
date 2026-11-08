# Spec: UX-правки, автодетекция вопросов и слайды

**Status:** ready-for-agent
**Feature slug:** `ux-slides`
**Created:** 2026-11-08
**Decisions source:** пилотная проверка на Mac и Android, 2026-11-08

## Problem Statement

Пилотная сессия на реальном деплое показала четыре проблемы:

1. Когда лекции/стенограммы не хватает, Gemini честно пишет «этой информации не было в контексте», но
   UI показывает это как обычный текст ответа. Пользователь начинает читать и только потом понимает,
   что это не ответ по лекции.
2. Стенограмма растёт вниз бесконечно, и страница становится длиннее. Нужно окно фиксированного
   размера с внутренней прокруткой.
3. Ассистент не понимает, что прозвучал вопрос, — авто-ответ работает только через кнопку. Нужна
   автодетекция вопроса после финальной фразы.
4. Нет возможности добавить слайды лекции (PDF/PPTX/DOCX), хотя реальные лекции имеют файлы до
   50 МБ.

Остальное в пилоте работает: прямой голос распознаётся, ответ приходит быстро, при уходе с вкладки
запись останавливается с объяснением.

## Solution

- Ответы, в которых модели не хватило данных лекции, начинаются с маркера. UI убирает маркер из
  текста и показывает бейдж «Общий ответ».
- Стенограмма живёт в окне фиксированной высоты (~40% экрана) с внутренним скроллом, автоскроллом
  вниз и кнопкой «вниз», когда пользователь прокрутил вверх.
- После каждой финальной фразы клиент проверяет её эвристикой на вопрос и автоматически отправляет
  `answer.request` с текстом фразы. В UI есть переключатель «Авто-ответ на вопросы» (по умолчанию
  включён) и дедупликация по интервалу.
- Появляется загрузка слайдов: PDF/PPTX/DOCX/TXT/MD до 50 МБ на файл, только в память на время
  сессии. Текст слайдов попадает в промпт LLM, файлы не сохраняются.

## User Stories

1. As a student, I want the answer card to show a visible badge when the model did not have lecture
   data, so that I do not confuse a general answer with a lecture-based one.
2. As a student, I want the marker text to be absent from the answer itself, so that the card stays
   clean.
3. As a student, I want the badge to appear during streaming as soon as the marker is detected, so
   that I know the answer type immediately.
4. As a student, I want the copy button to copy the answer without the marker, so that my notes stay
   clean.
5. As a student, I want the transcript in a fixed-height window with its own scrollbar, so that the
   page length does not change during a lecture.
6. As a student, I want the transcript to auto-scroll to the newest phrase while I am at the bottom.
7. As a student, I want scrolling up to stop auto-scroll, so that I can re-read old phrases.
8. As a student, I want a “вниз” button when I have scrolled up, so that I can return to the newest
   phrase in one click.
9. As a student, I want new final phrases to respect my scroll position, so that I am not yanked away
   from reading.
10. As a student, I want the transcript window to keep announcing updates through `aria-live`, so
    that screen readers stay usable.
11. As a student, I want questions that end with `?` to trigger an answer automatically, so that I do
    not need to press a button during a lecture.
12. As a student, I want phrases with question words («почему», «как», «что такое», …) to also trigger
    an answer, so that spoken questions without punctuation work.
13. As a student, I want non-question lecture phrases to never trigger an answer, so that the assistant
    does not interrupt with noise.
14. As a student, I want the automatic answer to use the exact question phrase, so that the model gets
    the question, not the surrounding context.
15. As a student, I want repeated questions to be suppressed for 10 seconds, so that the same question
    does not fire twice.
16. As a student, I want a toggle «Авто-ответ на вопросы» in the UI, so that I can disable automation
    when the lecturer speaks quickly.
17. As a student, I want the toggle to persist between sessions, so that I set it once.
18. As a student, I want the manual button and the manual question field to keep working, so that
    automation is an addition, not a replacement.
19. As a student, I want an automatic answer to never start while another answer is streaming, so that
    answers do not overlap.
20. As a student, I want to upload PDF, PPTX, DOCX, TXT and MD files of the lecture, so that the
    assistant knows the material.
21. As a student, I want files up to 50 MB to be accepted, so that real lecture decks fit.
22. As a student, I want an immediate error when a file is too large or has an unsupported type, so
    that I can fix the upload.
23. As a student, I want to see the list of uploaded files and remove any of them, so that I control
    what is in context.
24. As a student, I want the assistant to use slide text when answering, so that answers reference the
    actual material.
25. As a student, I want my files to live only for the current session and never touch disk, so that
    privacy is preserved.
26. As a student, I want the files to disappear when the session stops, so that nothing lingers after
    a lecture.
27. As a developer, I want the WebSocket event contract to stay unchanged by these features, so that
    existing fixtures and fakes keep working.
28. As a developer, I want question detection as a pure, tested function, so that the heuristic can be
    tuned without touching the UI.
29. As a developer, I want slide parsing behind the existing app seams, so that providers and pipeline
    do not learn file formats.
30. As a developer, I want slide text injected into the LLM prompt only, so that Groq/ASR behavior does
    not change.
31. As a pilot operator, I want a manual checklist for quiet and noisy speech, so that ASR limits are
    measured honestly.
32. As a pilot operator, I want the 50 MB limit documented as a free-tier-safe choice, so that future
    size changes are deliberate.

## Implementation Decisions

### Ответ «Общий ответ» (маркер + бейдж)

- Системный промпт Gemini дополняется требованием: если данных лекции и стенограммы недостаточно,
  ответ должен начинаться со строки `НЕТ ДАННЫХ ЛЕКЦИИ:`, после которой идёт общий ответ. Если
  данных достаточно — маркер не используется.
- WebSocket-контракт не меняется. Детекция маркера — на клиенте: UI знает константу маркера,
  убирает префикс из накопленного текста и показывает бейдж «Общий ответ».
- Бейдж появляется, как только накопленный текст содержит маркер целиком; до этого текст рисуется
  без изменений. Частичный маркер не показывается.
- Кнопка «Копировать» копирует текст без маркера. Бейдж отображается в статусе карточки.
- FakeLLM по умолчанию отвечает без маркера (ответ «по лекции»); для теста «общего ответа»
  используется отдельная конфигурация fake.
- Маркер — одна строка-константа, дублированная в промпте и на клиенте; это осознанное решение в
  пользу неизменного контракта.

### Окно стенограммы

- Контейнер стенограммы получает фиксированную высоту `40dvh` с минимумом и максимумом
  (`min-h`/`max-h`), внутренний скролл и `overflow-y: auto`.
- Автоскролл работает только когда пользователь находится у нижнего края (порог в несколько
  пикселей). Новая фраза скроллит вниз только в этом случае.
- Если пользователь прокрутил вверх, появляется кнопка «вниз»; нажатие возвращает к последней
  фразе и снова включает автоскролл.
- `aria-live="polite"` остаётся на контейнере; визуальный маркер «промежуточная/финальная» не
  меняется.
- Высота на десктопе и телефоне одинаковая по правилу `40dvh`; проверяется, что окно не создаёт
  горизонтального скролла.

### Автодетекция вопроса

- Детекция выполняется на клиенте после события `transcript.final`. Контракт не меняется.
- Чистая функция `looksLikeQuestion(text)` возвращает true, если:
  - фраза заканчивается на `?`; или
  - фраза содержит вопросительные слова («почему», «как», «что такое», «каким образом», «кто»,
    «когда», «где», «зачем», «какой», «чем отличается», `why`, `how`, `what`, `who`, `when`,
    `where`, `difference`) и при этом длина фразы ≤ 300 символов.
- Слишком длинная финальная фраза (более 300 символов) не считается вопросом.
- Сработавшая детекция отправляет тот же `answer.request` с `question` = текст финальной фразы.
- Дедупликация: между автоматическими запросами выдерживается интервал 10 секунд; повтор того же
  вопроса (нормализованный текст) в этот интервал игнорируется.
- Авто-ответ не запускается, пока идёт другой ответ (`answer_streaming`).
- Переключатель «Авто-ответ на вопросы» по умолчанию включён и сохраняется в `localStorage`.
- Ручные кнопки «Ответить» и «Ответить сейчас» работают как раньше.
- Если пилот покажет много ложных срабатываний, следующим шагом станет карточка-подтверждение —
  это задокументировано, но не реализуется сейчас.

### Загрузка слайдов

- Новый REST-шов: `POST /api/slides` с сырым телом файла и заголовками `X-Session-Id` и `X-Filename`. Сырое тело выбрано вместо multipart, чтобы Starlette не создавал временный файл на диске для больших загрузок.
  Ответ — JSON со списком принятых файлов. `DELETE /api/slides/{file_id}` убирает файл. Оба
  эндпоинта требуют существующую сессию иначе отвечают 404/`invalid_event`-совместимой ошибкой.
- Поддерживаемые типы: `pdf`, `pptx`, `docx`, `txt`, `md`. Лимит — 50 МБ на файл, не более 5 файлов
  на сессию и не более 150 МБ суммарно.
- Парсинг в памяти:
  - PDF — `pypdf`, текст всех страниц;
  - PPTX — `python-pptx`, текст по слайдам с номерами слайдов;
  - DOCX — `python-docx`, абзацы;
  - TXT/MD — как текст.
- Файлы не пишутся на диск ни в каком виде; тело читается потоком в память с лимитом 50 МБ.
- Извлечённый текст обрезается: до 100 000 символов на файл и 200 000 на сессию; если текст больше,
  в промпт идёт пометка «(текст обрезан)».
- Текст слайдов хранится в состоянии сессии и передаётся в LLM как отдельный блок промпта
  «Слайды лекции» между контекстом и стенограммой. ASR-промпт (термины для Groq) в этом этапе не
  меняется.
- UI: кнопка «Слайды» в карточке сессии, выбор нескольких файлов, список загруженных с именами и
  размерами, удаление файла. Ошибки «слишком большой файл», «неподдерживаемый тип», «нет сессии»
  показываются в карточке.
- При `session.stop`, обрыве соединения и вытеснении сессии слайды очищаются вместе с сессией.
- 50 МБ совместимо с Cloudflare (лимит тела запроса free-плана — 100 МБ) и с памятью Mac/Oracle.

### Швы и модули (codebase-design)

- Контракт WebSocket не меняется — ни одного нового события.
- Слайды — отдельный REST-шов с собственным небольшим интерфейсом (`upload`, `list`, `remove`) и
  глубокой реализацией парсинга за ним; пайплайн аудио ничего о файлах не знает.
- Вопрос-эвристика — чистая функция с тестами; UI зависит от неё, сервер нет.
- Маркер ответа — константа и чистый стриппер текста на клиенте с тестами.
- Промпт LLM собирается в одном месте и получает опциональный блок слайдов; адаптеры провайдеров
  не меняются.

## Testing Decisions

Хорошие тесты проверяют внешнее поведение: видимый текст и бейдж, позицию скролла, отправленные
события, список файлов и содержимое промпта. Реальные сети и парсеры больших файлов не
используются в юнит-тестах.

- Маркер: юнит-тесты стриппера (полный, частичный, отсутствующий маркер, маркер в середине текста
  не трогается); UI-тест, что бейдж появляется во время стриминга и копия не содержит маркер.
- Окно: UI-тесты автоскролла у нижнего края, остановки при прокрутке вверх, появления кнопки
  «вниз» и возврата автоскролла по клику.
- Детектор: юнит-тесты на `?`, вопросительные слова, длинные фразы, обычные утверждения; UI-тесты,
  что финальная фраза-вопрос отправляет `answer.request` с текстом, переключатель выключает
  поведение, повтор в течение 10 секунд подавляется, во время стриминга авто-ответ не запускается.
- Слайды: backend-тесты через TestClient — загрузка маленького PDF/PPTX/DOCX из байтов, текст
  попадает в вызов FakeLLM, 413 на >50 МБ, 415 на неверный тип, 404 без сессии, удаление файла,
  очистка после `session.stop`, отсутствие файлов на диске. Frontend-тесты с фейковым fetch —
  список, ошибка и удаление.
- Ручная проверка: тихая речь, шумная аудитория, вопрос без вопросительного слова, лекция с
  реальными слайдами 30–50 МБ, телефон с теми же сценариями.

## Out of Scope

- Structured output Gemini и детекция вопроса самой LLM с confidence.
- Карточка «Похоже на вопрос. Ответить?».
- Хранение слайдов в БД, OCR, извлечение картинок, экспорт в RAG.
- Улучшение ASR для шёпота/шума (только ручное тестирование и фиксация результатов).
- Диаризация, комнаты, история вопросов.
- Изменение WebSocket-контракта.
- Отправка слайдов в Groq и терминологический словарь для ASR.

## Further Notes

- Порядок работ: 1) окно стенограммы и бейдж ответа; 2) автодетекция вопроса; 3) слайды.
- Пилотные замеры 2026-11-08: стенограмма через Groq ~0,5–0,9 с, ответ через Gemini 3.6 ~1,5 с.
- 50 МБ выбрано по размерам реальных лекций пользователя; при превышении лимитов бесплатного
  Cloudflare план изменится осознанно.
- Тихая и шумная речь остаются сценариями ручного тестирования; по результатам возможен отдельный
  тикет на аудио-параметры.

## Manual Verification

- [ ] На десктопе: ответ без данных лекции показывает бейдж «Общий ответ», маркер из текста убран,
      копия чистая.
- [ ] Стенограмма не удлиняет страницу; автоскролл вниз; после прокрутки вверх появляется «вниз»,
      по клику возвращается к последней фразе.
- [ ] Вопрос с `?` и вопрос с «почему» запускают ответ автоматически; обычная фраза — нет.
- [ ] Переключатель «Авто-ответ» выключает автоматику; настройка переживает перезагрузку страницы.
- [ ] Два одинаковых вопроса подряд не вызывают двойной ответ.
- [ ] Загружается PDF, PPTX, DOCX, TXT; файл >50 МБ даёт понятную ошибку; удаление работает;
      после остановки сессии файлы исчезают.
- [ ] Ответ использует текст слайдов; ASR ведёт себя как раньше.
- [ ] На телефоне: те же проверки; окно стенограммы читается, нет горизонтального скролла.
- [ ] Тихая речь и шумная аудитория: замерить, что распознаётся, а что нет; записать результаты в
      комментарий тикета.
- [ ] Лекция с реальным файлом 30–50 МБ не упирается в лимиты Cloudflare/памяти.
