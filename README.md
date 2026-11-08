# Sotto

Sotto is a lecture assistant: it listens to a lecture, transcribes it, and answers
questions from the lecture context. This repository currently contains the walking-skeleton
foundation — a web app, an API, shared root commands, and CI. Audio, WebSocket, ASR, and LLM
integrations arrive in later tickets.

## Prerequisites

- **Node.js** 20 or newer (tested with 26.8.2) and the bundled **npm** (tested with 11.19.1).
- **uv** (tested with 0.13.7). It manages Python itself, so a system Python 3.13 is **not**
  required — `uv sync` downloads and pins CPython 3.13 from `apps/api/.python-version`.
- No pnpm, Docker, or database is needed.

Install `uv` with Homebrew (`brew install uv`) or the official installer:
<https://docs.astral.sh/uv/getting-started/installation/>.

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

The app works without a `.env` file; all values have defaults.

## Run

```bash
npm run dev
```

This starts both processes and streams their logs:

- API (FastAPI + Uvicorn): <http://127.0.0.1:8000> — health check at `/api/health`.
- Web (Vite): <http://localhost:5173> — open this in the browser.

In development Vite proxies `/api` to the API, so the browser talks to a single origin. The
home page requests `/api/health` and shows the API status and version returned by the real
endpoint. Stopping either process stops both (`concurrently --kill-others`).

## Root commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the API and the web app together. |
| `npm run lint` | ESLint for the web app, Ruff for the API. |
| `npm run typecheck` | `tsc --noEmit` for the web app, mypy for the API. |
| `npm run test` | Vitest for the web app, pytest for the API. |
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
| `VITE_API_PROXY_TARGET` | `http://localhost:8000` | Target of the Vite dev-server proxy for `/api`. |

The provider variables listed as comments in `.env.example` (`GROQ_API_KEY`,
`GEMINI_API_KEY`, provider selection, log settings) will be wired up in later tickets.

## Repository structure

```text
.
├── apps/
│   ├── api/                  FastAPI application (Python 3.13, uv)
│   │   ├── app/
│   │   │   ├── __init__.py   Package version
│   │   │   └── main.py       App factory and /api/health endpoint
│   │   ├── tests/            pytest suite
│   │   ├── pyproject.toml    Dependencies, Ruff, mypy, pytest config
│   │   └── .python-version   Pins Python 3.13 for uv
│   └── web/                  Vite + React + TypeScript app
│       ├── src/
│       │   ├── components/ui/  shadcn/ui components (Card, Badge)
│       │   ├── lib/            Shared helpers (cn)
│       │   ├── App.tsx         Health-status screen
│       │   ├── App.test.tsx    RTL test with mocked fetch
│       │   └── main.tsx        Entry point
│       ├── components.json   shadcn/ui configuration
│       ├── tailwind.config.js
│       └── vite.config.ts    Dev proxy and Vitest config
├── .github/workflows/ci.yml  Backend and frontend CI jobs
├── .env.example
└── package.json              npm workspaces and root commands
```

## CI

GitHub Actions runs on every push and pull request to `main`:

- **Backend** — `uv sync --frozen --python 3.13`, `ruff check`, `ruff format --check`, `mypy`,
  `pytest`.
- **Frontend** — `npm ci`, ESLint, `tsc --noEmit`, Vitest, production build.

No API keys or secrets are needed in CI; the current tests use the FastAPI test client and a
mocked `fetch`.
