# Sotto

Sotto is a lecture assistant: it listens to a lecture, transcribes it, and answers
questions from the lecture context. This repository contains the web app, the API, shared JSON
fixtures, shared root commands, and CI. Accounts use Google sign-in, users live in SQLite, and a
lecture session belongs to the user who created it. ASR uses a deterministic fake by default and
can be switched to the real Groq Whisper adapter; answers use a deterministic fake LLM by default
and can be switched to Gemini through the official SDK.

## Prerequisites

- **Node.js** 20 or newer (tested with 26.8.2) and the bundled **npm** (tested with 11.19.1).
- **uv** (tested with 0.13.7). It manages Python itself, so a system Python 3.13 is **not**
  required: `uv sync` downloads and pins CPython 3.13 from `apps/api/.python-version`.
- No pnpm or Docker is needed. User accounts use SQLite; the API creates the database file lazily.

Install `uv` with Homebrew (`brew install uv`) or the official installer:
<https://docs.astral.sh/uv/getting-started/installation/>.

Material previews render the first page of PDF, PPTX and DOCX through headless LibreOffice. On
macOS install it with `brew install --cask libreoffice`. Without it uploads still work, but those
cards have no preview image.

## Install

From the repository root:

```bash
npm install
uv sync --directory apps/api
```

`uv sync` creates `apps/api/.venv` and installs the API plus its dev tools. If you prefer to
install Python 3.13 explicitly first, run `uv python install 3.13`.

Copy the example environment file if you want local overrides:

```bash
cp .env.example .env
```

The app works without a `.env` file for the fake ASR and LLM providers. A working Google login
also needs the account settings described in [User accounts and Google sign-in](#user-accounts-and-google-sign-in).

## Run

```bash
npm run dev
```

This starts both processes and streams their logs:

- API (FastAPI + Uvicorn): <http://127.0.0.1:8000>, health check at `/api/health`.
- Web (Vite): <http://localhost:5173>, open this in the browser.

In development Vite proxies both `/api` and the WebSocket endpoint `/ws` to the API, so the
browser talks to a single origin (no CORS or mixed content). The home page requests
`/api/auth/me` and `/api/auth/config`. Without a login session it shows `/login`; the public
`/subscriptions` page is available without an account. After Google sign-in the workspace opens
`/ws` and creates an in-memory lecture session without touching the microphone, so materials and
questions are available before recording starts. The session id is kept in `localStorage`; after
a reload the same user restores the same session, replays the final transcript lines, restores
the material list and lecture context, and shows when the session started. A different user on
the same browser gets `session_not_found` and a fresh session.
Context edits in the ready or paused state are sent to the session immediately, and a changed
context is flushed before recording starts again. “Слушать лекцию” asks for
microphone permission and streams 16 kHz mono PCM16 frames, “Остановить” pauses recording while
keeping the lecture data, and “Сбросить сессию” asks for confirmation before starting a new lecture.
If the saved session has expired, the client silently starts a fresh one.
Silero VAD drops silence, the server chunks speech with a 1 s overlap, and the ASR provider
returns `transcript.partial` events that appear in the transcript card. The default ASR provider
is the deterministic fake; set `ASR_PROVIDER=groq` to use the real Groq Whisper adapter. A pause
of 1.2 s or more finalizes the phrase into `transcript.final`; repeated words at chunk boundaries
are removed. The question card sends a typed question, can answer detected spoken questions automatically,
and streams the response from the fake LLM by default into the answer history below the card;
set `LLM_PROVIDER=gemini` to use the real Gemini adapter. Questions heard while an answer is
being prepared wait in a collapsible list “Неотвеченные вопросы (N)” under the field: up to ten
are stored, each row shows the full question text and a checkbox, and the list expands and
collapses from its header. Tapping a row sends only that question; checkboxes select up to five
for one request. The action button reads “Ответить все” for up to five questions, “Ответить на
последние 5” for a longer list, and “Ответить на N” for a selection; sent questions leave the
list. With an empty question field “Спросить” sends the same batch as the action button, the
checked questions when any are checked, and falls back to the last two transcript sentences when
the list is empty. Every unanswered-question request, including a single question, carries the
instruction to answer each question separately and numbered. The history keeps every
answer of the session newest first, collapses older answers to their question, and restores the
stored history after a reload; reset clears it. Answers that need general knowledge instead of
lecture data carry an “Общий ответ” badge. The transcript has a fixed-height
scroll area. Lecture materials accept PDF, PPTX, DOCX, TXT and MD slides plus JPEG, PNG, WebP and GIF
board photos: up to 50 MB per file, 10 files and 150 MB per session. Materials can be added before
recording starts, while it runs or during a pause, by dragging files onto the highlighted zone or
through the file picker. Photos are downscaled in the browser to 1920px on the long side and
re-encoded as JPEG at quality 0.85; a GIF keeps its first frame. Materials appear as a
horizontally scrolling strip of compact cards: each card shows the type badge in the top-left
corner, the thumbnail preview (the photo itself or the first page of a PDF, PPTX or DOCX rendered
by LibreOffice at upload) and the file name below it. A long name fades at the right edge and
scrolls to the end on hover after a short delay; it returns to the start when the pointer leaves.
A soft red delete cross appears in the top-right corner on hover or keyboard focus and ignores
pointer events while hidden, so a touch opens the material viewer instead of deleting. Tapping a
card opens the fullscreen material viewer with the enlarged preview, the full file name, a close
cross, and delete for touch screens; PDFs open in a new tab only from the explicit button in the
viewer. Without LibreOffice uploads still succeed and the card simply shows no preview image.
Stopping either process stops both (`concurrently --kill-others`).

## User accounts and Google sign-in

The public pages are `/login`, `/subscriptions`, and the SPA assets. The lecture workspace at `/`
requires a Sotto login session. `/api/health`, `/api/auth/config`, and the Google OAuth routes are
public. `/api/auth/me`, `/api/auth/logout`, `/ws`, and all material routes require the login
session.

Auth routes:

- `GET /api/auth/config` returns `{ "google": true | false }`.
- `GET /api/auth/google/login` starts the server-side Google OAuth redirect. It accepts a safe
  local `next` path.
- `GET /api/auth/google/callback` creates or updates the user, sets the login cookie, and returns
  to `next` or `/`.
- `GET /api/auth/me` returns the public profile or `null` for a guest.
- `POST /api/auth/logout` clears the login session.

The login cookie is HttpOnly, `SameSite=Lax`, lasts 30 days by default, and is `Secure` in
production. The first successful Google login creates a row in the SQLite `users` table. The
lecture session is owned by that user; another user cannot restore it or read its materials.

A working Google login needs an OAuth Client ID of type **Web application** in Google Cloud
Console, the redirect URIs below, and at least one test user while the consent screen is in
Testing mode:

- `http://localhost:8080/api/auth/google/callback` for local Caddy.
- `http://localhost:5173/api/auth/google/callback` for the Vite dev server.
- `https://sotto.xjoyken.dev/api/auth/google/callback` for production.

Set the values from `.env.example`; the production runbook has the full checklist. On the Mac
fallback, run `./scripts/setup-google-oauth.sh`: it opens the Google Cloud pages, captures the
client ID and secret without echoing them, writes `$HOME/.config/sotto/sotto.env`, restarts the
API and checks `/api/auth/config`. Use `SOTTO_ENV_FILE=.env ./scripts/setup-google-oauth.sh` for a
repository-local env file. Without `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, the app still
starts, `/api/auth/config` returns `google: false`, and the login page shows that Google sign-in
is unavailable. The API tests use a fake OAuth provider, so they do not need Google credentials.

The user database defaults to `data/sotto.db` next to the API. Production should set
`SQLITE_PATH` to a persistent path outside the repository with file mode 0600. Cloudflare Access
remains the outer pilot gate for now; the app session already protects the API and WebSocket, so
Access can be removed later without exposing lecture data.

## Production deployment

The production runbook lives in [`deploy/README.md`](./deploy/README.md). It covers an Oracle
Cloud Always Free VM, a Cloudflare Tunnel for `sotto.xjoyken.dev`, Cloudflare Access email OTP,
Google OAuth and SQLite users, systemd, Caddy, updates, rollback and the PC fallback. The
production environment template is [`deploy/sotto.env.example`](./deploy/sotto.env.example).

After deployment, check the public path from the repository root:

```bash
npm run smoke:public -- --base-url https://sotto.xjoyken.dev
```

With Cloudflare Access enabled, create a service token, add a Service Auth policy for it, and
pass `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` in the environment.

The full manual deployment and browser checklist is in
[`.scratch/production-deploy/spec.md`](./.scratch/production-deploy/spec.md#manual-verification).

## Root commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the API and the web app together. |
| `npm run lint` | ESLint for the web app, Ruff for the API. |
| `npm run typecheck` | `tsc --noEmit` for the web app, mypy for the API. |
| `npm run test` | Vitest for the web app, pytest for the API. |
| `npm run smoke:asr` | Sends a local WAV file to the real Groq ASR and prints the text and latency. |
| `npm run smoke:llm` | Streams a real Gemini answer for a question and prints timings. |
| `npm run smoke:public` | Checks the deployed health endpoint, the SPA, and the WebSocket auth gate. |
| `npm run build` | Production build of the web app (`apps/web/dist`). |

Backend checks can also be run directly from `apps/api`:

```bash
cd apps/api
uv run ruff check .
uv run ruff format --check .
uv run mypy .
uv run pytest
```

Frontend checks can be scoped to the workspace:

```bash
npm run lint --workspace @sotto/web
npm run typecheck --workspace @sotto/web
npm run test --workspace @sotto/web
npm run build --workspace @sotto/web
```

## Environment variables

`.env.example` documents the available variables. `.env` and other local env files are
gitignored; only `.env.example` is committed.

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_API_PROXY_TARGET` | `http://localhost:8000` | Target of the Vite dev-server proxy for `/api` and `/ws`. |
| `ASR_PROVIDER` | `fake` | `fake` for offline tests, `groq` for real Whisper transcription. |
| `GROQ_API_KEY` | none | Required when `ASR_PROVIDER=groq`; the API fails at startup without it. |
| `GROQ_MODEL` | `whisper-large-v3-turbo` | Groq transcription model. |
| `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` | OpenAI-compatible Groq API base URL. |
| `GROQ_TIMEOUT_SECONDS` | `60` | Timeout for one transcription request. |
| `LLM_PROVIDER` | `fake` | `fake` for offline tests, `gemini` for real answers. |
| `GEMINI_API_KEY` | none | Required when `LLM_PROVIDER=gemini`; the API fails at startup without it. |
| `GEMINI_MODEL` | `gemini-3.8-flash` | Primary Gemini model used for answers. |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.6-flash,gemini-3.5-flash-lite` | Ordered fallback models for quota, 5xx and timeout errors. |
| `GEMINI_TIMEOUT_SECONDS` | `10` | Timeout for one Gemini request. |
| `GOOGLE_CLIENT_ID` | none | Google OAuth Web application client ID. Without it Google sign-in is disabled. |
| `GOOGLE_CLIENT_SECRET` | none | Google OAuth client secret. Keep it in the environment, never in git. |
| `GOOGLE_REDIRECT_URI` | `http://localhost:8080/api/auth/google/callback` | Exact redirect URI registered in Google Cloud Console. |
| `SESSION_SECRET` | dev value | Signs the login cookie. Use a long random value, required when `SESSION_COOKIE_SECURE=true`. |
| `SESSION_COOKIE_SECURE` | `false` | Set `true` on HTTPS production and `false` for local HTTP. |
| `SESSION_MAX_AGE_SECONDS` | `2592000` | Login session lifetime in seconds (30 days). |
| `SQLITE_PATH` | `data/sotto.db` | User database path. Production uses a persistent path outside the repository. |
| `ALLOWED_ORIGINS` | local 5173 and 8080 origins | Comma-separated browser origins allowed for CORS and `/ws`. |
| `LOG_LEVEL` | `INFO` | Root log level (`DEBUG`, `INFO`, `WARNING`, …). |
| `LOG_TRANSCRIPT` | `false` | Also log ASR transcript text; keep off in normal runs. |

## Real Groq ASR (optional)

The fake provider is the default so tests and CI need no credentials. To transcribe with Groq,
put the key in the repository `.env` (never commit it):

```bash
ASR_PROVIDER=groq
GROQ_API_KEY=your-key
```

or export it for one run:

```bash
ASR_PROVIDER=groq GROQ_API_KEY=your-key npm run dev
```

Selecting `ASR_PROVIDER=groq` without `GROQ_API_KEY` stops the API at startup with a message
that names the missing variable. Rate limits, timeouts and 5xx responses are reported as
recoverable `rate_limited` or `asr_failed` errors; the session keeps accepting audio and later
chunks are still transcribed.

To check the adapter without the browser, use the CLI smoke command with a mono 16-bit PCM WAV:

```bash
npm run smoke:asr -- apps/api/tests/fixtures/speech.wav
npm run smoke:asr -- lecture.wav --prompt "машинное обучение" --language ru
```

The command prints the recognized text, detected language, audio duration and response time.
Per-chunk logs include the session ID, chunk number, provider, model, audio duration, Groq
latency and character count. Transcript text is not logged.

## Real Gemini answers (optional)

The fake LLM is the default so tests and CI need no credentials. To answer with Gemini, add the
key to the repository `.env` (never commit it):

```bash
LLM_PROVIDER=gemini
GEMINI_API_KEY=your-key
```

or export it for one run:

```bash
LLM_PROVIDER=gemini GEMINI_API_KEY=your-key npm run dev
```

Selecting `LLM_PROVIDER=gemini` without `GEMINI_API_KEY` stops the API at startup with a message
that names the missing variable. The adapter uses an ordered chain:
`gemini-3.8-flash` → `gemini-3.6-flash` → `gemini-3.5-flash-lite`. It switches before the first
token on quota (`429`), 5xx and timeout errors; a `400/401/403/404` is reported as a configuration
error instead of silently changing models. The first two models use thinking disabled for a fast
first token; the lite model does not receive a thinking config because it rejects one. When every
model fails, the existing recoverable `llm_failed` error is returned. The adapter streams
`answer.delta` events without changing the WebSocket contract and asks for a 3–6 sentence answer
in the question language based first on the lecture context and transcript.

Answer logs include the time to the first token, total response time, character count, provider
and model. The answer text is not logged.

To check Gemini without the browser:

```bash
npm run smoke:llm -- --question "Что такое машинное обучение?" \
  --context "Тема лекции: введение в ML"
```

The command streams the answer to stdout and prints time to first token, total time and character
count.

## Logging

API logs are JSON lines on stdout and include a timestamp, level, logger and message. `LOG_LEVEL`
sets the level. ASR chunk logs include the session ID, chunk number, provider, model, audio
duration, latency and character count. Answer logs include time to first token, total time and
character count. Transcript text is not logged unless `LOG_TRANSCRIPT=true` is set explicitly.

## Running on Android via Cloudflare Tunnel

Mobile browsers only expose the microphone in a secure context, so a plain `http://<lan-ip>:5173`
address will not work. For a real lecture, expose the Vite dev server through an HTTPS tunnel:

```bash
# once
brew install cloudflared

# terminal 1
npm run dev

# terminal 2
cloudflared tunnel --url http://localhost:5173
```

Open the printed `https://…trycloudflare.com` URL in Android Chrome. Add that exact origin to
`ALLOWED_ORIGINS` in `.env` (comma-separated alongside the localhost entries) and restart
`npm run dev`; otherwise the WebSocket rejects the browser origin. The browser talks to Vite only;
Vite proxies both `/api` and `/ws` to the local API, so the tunnel does not need a second port.
The free quick-tunnel URL is temporary and changes on every restart.

For real transcription and answers, put `ASR_PROVIDER=groq`, `GROQ_API_KEY`,
`LLM_PROVIDER=gemini` and `GEMINI_API_KEY` in `.env` before starting `npm run dev`. Keep the
laptop awake for the duration of the lecture.

## Mobile browser behavior

- The UI uses safe-area padding and `min-h-11` controls so it stays usable on Android Chrome; the
  transcript and answer text wrap instead of scrolling horizontally.
- During an active session the app requests the Screen Wake Lock API. If the browser denies it,
  a warning is shown and the session continues; on HTTPS the lock is normally granted.
- The lock is requested again when the tab becomes visible. Keep the tab active and the screen on:
  Android Chrome can suspend microphone capture when the tab is hidden or the phone is locked.
- If the tab becomes hidden or the phone is locked during a session, the app stops the microphone
  and explains what happened. The session stays open so the final transcript is not lost; press
  “Остановить” when you return, then “Слушать лекцию” to continue the same session. There is no
  background recording.
- A lost WebSocket shows “Соединение потеряно” and a “Подключиться снова” button. The server keeps
  the lecture session for an hour, and the same user restores it by the saved session id. Another
  account gets a fresh session.
- A session is limited to 4 hours. The server sends `session_limit` and `session.ended` when the
  limit is reached, even if only audio frames are arriving. Idle sessions are swept after 1 hour;
  both limits are covered by tests with a controlled clock.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Microphone button fails or permission is denied | Open the page over HTTPS or `localhost`, allow microphone access in Chrome site settings, then reload. |
| The phone opens the page but the microphone never starts | Do not use a plain LAN IP; use the Cloudflare Tunnel or another HTTPS endpoint. |
| `ASR_PROVIDER=groq` or `LLM_PROVIDER=gemini` stops the API at startup | The error names the missing variable (`GROQ_API_KEY` or `GEMINI_API_KEY`). Add it to `.env` or the environment. |
| `rate_limited` / `llm_failed` during a long lecture | Groq and Gemini free tiers have rate limits. The session keeps running; wait a little and ask again, or reduce concurrent users. |
| Recording stops when the screen locks or the tab is hidden | Keep the tab active and the screen on. The Wake Lock warning appears when the browser cannot hold the screen. |
| “Соединение потеряно” | The API or tunnel went away. Press “Подключиться снова”; the same user can restore the session for an hour by the saved id. |
| Google login button is disabled | Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, register the exact redirect URI, and restart the API. `/api/auth/config` should return `{"google":true}`. |
| WebSocket closes or materials return 401 | Sign in. The WS and material routes require the Sotto login cookie; a session owned by another user returns 404. |
| SQLite cannot be opened | Check that `SQLITE_PATH` points to a writable directory. The API creates the parent with mode 0700 and the file with mode 0600. |
| API status is unavailable | Make sure `npm run dev` is running and `/api/health` responds on port 8000. |

## Walking skeleton Definition of Done

- [x] `npm run dev` serves the web app and API and supports the full fake-provider flow
  “microphone → transcript → answer”.
- [ ] A real Groq + Gemini session on desktop Chrome and Android Chrome through an HTTPS tunnel
  has been performed manually.
- [ ] A 90-minute lecture has been run without crashes.
- [x] Audio is not written to disk, and transcript text is not logged by default.
- [x] All tests and CI checks are green.
- [x] This README covers install, environment variables, run, tests, the Android tunnel and the
  Groq/Gemini smoke commands.
- [x] Per-chunk logs include ASR latency, and answer logs include time to first token and total
  response time.

The unchecked manual checks require real API keys, a phone and a live lecture; they are tracked
in the walking-skeleton tickets.

## Repository structure

```text
.
├── apps/
│   ├── api/                  FastAPI application (Python 3.13, uv)
│   │   ├── app/
│   │   │   ├── __init__.py   Package version
│   │   │   ├── asr.py        ASR protocol, errors and deterministic fake
│   │   │   ├── audio.py      AudioConfig, Silero VAD and fake VAD
│   │   │   ├── auth.py       Google OAuth, login session and current-user seam
│   │   │   ├── config.py     Environment settings and provider selection
│   │   │   ├── events.py     Pydantic event contract
│   │   │   ├── fallback.py   Ordered Gemini fallback stream
│   │   │   ├── gemini_llm.py Real Gemini answer adapter
│   │   │   ├── groq_asr.py   Real Groq Whisper adapter
│   │   │   ├── llm.py        LLM protocol and deterministic fake
│   │   │   ├── materials.py  In-memory material parsing and session storage
│   │   │   ├── pipeline.py   VAD chunking, ASR queue, transcript assembly
│   │   │   ├── sessions.py   In-memory sessions, clock, limits, sweeper
│   │   │   ├── smoke.py      Public smoke URL/header helpers
│   │   │   ├── transcript.py Final transcript store and 10-minute excerpt
│   │   │   ├── users.py      UserStore seam and SQLite users adapter
│   │   │   └── main.py       App factory, auth routes, /api/health, /ws endpoint
│   │   ├── scripts/          Groq, Gemini and public deployment smoke commands
│   │   ├── tests/            pytest suite (health, contract, WebSocket, audio, ASR, LLM, smoke)
│   │   ├── pyproject.toml    Dependencies, Ruff, mypy, pytest config
│   │   └── .python-version   Pins Python 3.13 for uv
│   └── web/                  Vite + React + TypeScript app
│       ├── src/
│       │   ├── components/      AccountMenu, LoginPage, SubscriptionsPage, materials, answers
│       │   ├── components/ui/  shadcn/ui components (Card, Badge) and shared button styles
│       │   ├── lib/            auth, router, Zod contract, SessionClient, markers, question detector
│       │   ├── test/           Fake SessionClient, auth fixtures and fixture loader
│       │   ├── App.tsx         Lecture workspace
│       │   ├── AppRoot.tsx     Auth gate and page routing
│       │   └── main.tsx        Entry point
│       ├── components.json   shadcn/ui configuration
│       ├── tailwind.config.js
│       └── vite.config.ts    Dev proxy (/api, /ws) and Vitest config
├── contracts/
│   ├── client/               One JSON fixture per client event
│   └── server/               One JSON fixture per server event
├── deploy/                   Oracle + Caddy + Cloudflare Tunnel artifacts
├── scripts/                  Setup wizards, including Google OAuth for the Mac fallback
├── .github/workflows/ci.yml  Backend and frontend CI jobs
├── .env.example
└── package.json              npm workspaces and root commands
```

## WebSocket contract and session lifecycle

The realtime browser/server seam is `GET /ws`. Material uploads use the REST endpoints described
below. Both require the Sotto login cookie: without it `/ws` closes with code 1008 and material
REST routes return 401. A lecture session belongs to the user who created it; another user cannot
restore it and receives `session_not_found` or 404. Every JSON event has a `type` field; both sides
validate events against the same shapes:

- API: Pydantic discriminated unions in `apps/api/app/events.py`.
- Web: Zod discriminated unions in `apps/web/src/lib/contracts.ts`.
- Source of truth: one JSON fixture per event under `contracts/client/` and `contracts/server/`.
  Both test suites validate every fixture, so changing a shape without updating the fixtures and
  both schemas fails CI.

Client events currently handled: `session.start` (optional `context`, at most 4000 characters),
`session.stop`, `session.restore` (`sessionId`), `session.reset`, `session.context` (updated
lecture `context`, at most 4000 characters), and `answer.request` (optional
`question`). Server events defined by the contract: `session.started` (with `context` and
`restored`), `session.paused`, `transcript.partial`, `transcript.final`, `answer.started`,
`answer.delta`, `answer.done`, `answer.history`, `error`, and `session.ended`.

Session behavior:

- `session.start` creates an in-memory session owned by the current user and returns
  `session.started` with a unique `sessionId`, ISO 8601 `startedAt`, the lecture `context` and
  `restored: false`.
- `session.stop` pauses recording: it finalizes the current phrase, stops the audio pipeline and
  returns `session.paused`. The transcript, materials and connection stay alive.
- `session.restore` attaches to an existing owned session by id, returns `session.started` with
  `restored: true`, sends the stored answer history as `answer.history`, and replays every final
  phrase as `transcript.final`. An unknown, idle-expired, or other user's session returns the
  recoverable `session_not_found` error.
- `session.reset` ends the current session with `session.ended` and starts a fresh one with
  `session.started`.
- `session.context` replaces the lecture context of the current session, so context typed before
  recording or edited while paused reaches the next answer. An update before a session is attached
  returns the recoverable `session_not_found` error.
- Invalid JSON, unknown event types, a context longer than 4000 characters, and most lifecycle
  events before a session exists return an `error` (`invalid_event`) and keep the socket open.
- Closing the socket stops recording but keeps the session. The same user can restore it within
  the idle TTL; another user gets a fresh session.
- The maximum session duration is 4 hours: the server sends `session_limit`, then `session.ended`,
  and clears the session, including when a client tries to restore an expired session. The clock
  and limits are injectable, so tests advance time instead of waiting.
- A background sweeper removes sessions idle for 1 hour. Audio frames, questions, material uploads
  and deletes, pauses and restores extend the idle deadline. Tests use a controlled clock and a
  short sweeper interval.

The browser talks to the same origin: Vite proxies `/ws` (with WebSocket support) to the API. The
UI uses the typed `SessionClient` interface from `apps/web/src/lib/sessionClient.ts`; the real
implementation wraps `WebSocket`, and UI tests substitute an in-memory fake that implements the
same interface.

### Answer flow

- `answer.request` with a non-empty `question` answers that question. The client fills an empty
  field with the checked unanswered questions when any are checked, otherwise the latest
  unanswered questions up to five, one per line prefixed by the instruction to answer each
  separately and numbered; when none are unanswered it falls back to the last two transcript
  sentences. The server falls back to the latest `transcript.final` phrase only when the request
  carries no question at all.
- If there is neither a question nor a final phrase, the server returns `no_question` and never
  calls the LLM.
- The LLM request contains the question, the lecture context (up to 4000 characters) and the
  final transcript from the last 10 minutes, formatted with `mm:ss` timestamps.
- The configured LLM provider (the deterministic fake by default, Gemini when selected) streams
  several deltas: `answer.started`, one or more `answer.delta`, then `answer.done` whose text
  equals the concatenated deltas.
- Only one answer runs per session. A second request while streaming returns
  `answer_in_progress` and leaves the first answer untouched.
- A completed answer is stored in the lecture session with its question, raw text (including the
  general answer marker), status and completion time. A model failure is stored with the error text
  instead of answer text. Interrupted answers and answers cancelled by reset are not stored.
  `answer.history` returns the stored list on restore; reset clears it, and idle expiry or a server
  restart drops it with the session.
- An LLM error returns a recoverable `llm_failed` and becomes an error record: the answer history
  keeps the question and the error text instead of answer text. A lost socket records the
  in-flight answer as an error until the next restore replaces the history with the stored
  history.
- While an answer is being prepared, question phrases from new final transcript lines accumulate
  in the collapsible unanswered list under the question field: at most ten are stored, each with
  its full text and checkbox, and at most five are sent per press. An auto-answered question is
  not added, and sent questions leave the list. The list clears on reset, a new session, a lost
  connection or session expiry; a reload starts with it empty.
- The streaming answer appears at the top of the answer history and announces deltas through
  `aria-live`. Every finished answer shows its question, time and text, collapses to the question
  when a newer answer arrives, expands on tap and supports copy for completed answers; error
  records show the error text without a copy control. Copying strips the general answer marker.
- Pausing recording leaves an in-flight answer streaming at the top of the history. Restoring the
  session replaces the stored records with the server history; reset clears the history.
- The model never refuses for lack of context. Without lecture data it answers from general
  knowledge, starting the answer with `НЕТ ДАННЫХ ЛЕКЦИИ:`. The UI strips the marker and shows an
  “Общий ответ” badge; copying uses the clean text.
- A request with several questions is answered as numbered items. Duplicate questions are merged
  with the note «относится к обоим». In a mixed batch, items without lecture data are marked with
  the words «общие знания»; when no item is covered by the lecture, the whole answer starts with
  the marker.
- When “Авто-ответ на вопросы” is enabled, a final transcript phrase that looks like a question
  automatically sends `answer.request` with that phrase. The same question is suppressed for 10
  seconds; the setting is stored in `localStorage`.
- The transcript scrolls inside a fixed-height window. Auto-scroll pauses when the user scrolls up,
  and a “вниз” button returns to the newest phrase.

### Material uploads

- All material routes require the Sotto login cookie. A guest gets 401, and a session owned by
  another user gets 404 with «Сессия не найдена.».
- `POST /api/materials` accepts a raw file body with `X-Session-Id` and URL-encoded `X-Filename`.
  The legacy `/api/slides` path stays as a hidden alias for pages loaded before the rename.
- `GET /api/materials` lists the current files with `X-Session-Id`, so a restored session can rebuild
  its materials without re-uploading. Each file reports `kind`, `mime`, `size`, parsed `chars` and
  whether a preview exists.
- `GET /api/materials/{fileId}/preview` returns the card preview: the image itself for a photo or
  the PNG of the first PDF, PPTX or DOCX page rendered at upload.
- `GET /api/materials/{fileId}/content` returns the original file body with an inline
  `Content-Disposition`, so a PDF opens from the session without touching disk.
- `DELETE /api/materials/{fileId}` removes a file.
- The `/api/slides` paths stay as hidden aliases for list, upload, preview, content and delete.
- Supported formats: PDF, PPTX, DOCX, TXT and MD documents, plus JPEG, PNG, WebP and GIF board
  photos; up to 50 MB per file, 10 files and 150 MB per session.
- Text material content is parsed in memory, capped at 100k characters per file and 200k per
  session, and included in the LLM prompt under “Слайды лекции”. Photos are stored as image bytes
  and are not parsed into text.
- The browser downscales a photo to 1920px on the long side, re-encodes it as JPEG at quality 0.85
  and keeps only the first frame of a GIF before upload.
- Materials are never stored on disk and live with the session: a pause or disconnect keeps them,
  while reset or an hour of inactivity removes them. Preview conversion writes a temporary file
  that exists for seconds and is deleted immediately, including when conversion fails.

## CI

GitHub Actions runs on every push and pull request to `main`:

- **Backend**: `uv sync --frozen --python 3.13`, `ruff check`, `ruff format --check`, `mypy`,
  `pytest`.
- **Frontend**: `npm ci`, ESLint, `tsc --noEmit`, Vitest, production build.

No API keys or secrets are needed in CI. Backend tests use the FastAPI test client and an
injected clock; frontend tests use a fake `SessionClient` and a mocked `fetch`. Both jobs
validate the shared `contracts/` fixtures.
