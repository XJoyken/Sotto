# Spec: production deploy on `sotto.xjoyken.dev` + resilient Gemini chain

**Status:** ready-for-agent
**Feature slug:** `production-deploy`
**Created:** 2026-11-08
**Supersedes for deployment:** `plan/mvp-free-stack.md` hosting/HTTPS rows

## Problem Statement

The walking skeleton runs on a developer laptop. A student cannot open it from a phone, the
microphone requires a secure origin, and every restart loses the URL. The current Gemini default
is also a model that is no longer offered to new AI Studio users, and the two current Flash
models have low daily quotas. If the primary Gemini model runs out of quota, the answer flow stops
instead of using another available model.

The pilot needs one stable HTTPS address, a deployment that survives laptop sleep, a way to keep
random visitors out while using free API quotas, and a predictable fallback when a Gemini model
hits its limit.

## Solution

Deploy the existing walking skeleton to an Oracle Cloud Always Free VM, expose it at
`sotto.xjoyken.dev` through a Cloudflare Tunnel, serve the SPA and API from one origin with Caddy,
and protect the hostname with Cloudflare Access email OTP. Keep the laptop path only as a
fallback: the same tunnel can point at the PC if the Oracle VM is unavailable.

Replace the single Gemini model with an ordered model chain:
`gemini-3.8-flash` → `gemini-3.6-flash` → `gemini-3.5-flash-lite`. The chain switches before the
first answer token on quota (`429`), availability (`5xx`) and timeout errors. If every model
fails, the existing recoverable `llm_failed` error is returned. The WebSocket contract and UI do
not change.

## User Stories

1. As a student, I want to open `https://sotto.xjoyken.dev` on my phone, so that I do not need a
   laptop or a local development server.
2. As a student, I want the address to stay stable between lectures, so that I can bookmark it.
3. As a student, I want the site to use HTTPS, so that Android Chrome allows microphone access.
4. As a student, I want to sign in with a one-time email code, so that I do not manage another
   password.
5. As a student, I want an unauthorized visitor to be blocked before reaching the app, so that my
   lecture session and API quota are not exposed.
6. As a student, I want the existing microphone → transcript → answer flow to work unchanged on
   the deployed site.
7. As a student, I want the transcript to keep updating during a long lecture, so that I can
   follow the material.
8. As a student, I want the answer card to keep streaming deltas, so that the deployed version
   feels as responsive as the local one.
9. As a student, I want a clear recoverable error when all Gemini models are exhausted, so that I
   can retry after the quota resets.
10. As a student, I want the app to explain that the tab must stay active, so that I do not lose
    recording when I lock the phone.
11. As a student, I want the lost-connection state and “Начать заново” button on the deployed
    site, so that I can recover without a page reload.
12. As a pilot operator, I want a deployment that starts on boot and restarts after a crash, so
    that the service is available without a terminal.
13. As a pilot operator, I want the origin server to accept no public HTTP traffic except SSH, so
    that the attack surface stays small.
14. As a pilot operator, I want Cloudflare to terminate TLS and route only the configured
    hostname, so that certificates are not a manual chore.
15. As a pilot operator, I want a single origin for the SPA, API and WebSocket, so that there is
    no CORS or mixed-content configuration.
16. As a pilot operator, I want secrets in a root-owned environment file with `0600` permissions,
    so that API keys never enter git.
17. As a pilot operator, I want a documented update procedure, so that a code change can be
    deployed in a few commands.
18. As a pilot operator, I want a documented rollback, so that a bad release can be reverted
    without rebuilding the server.
19. As a pilot operator, I want the same tunnel configuration to work on the PC, so that an Oracle
    outage has a fallback.
20. As a developer, I want the Gemini model chain configurable through environment variables, so
    that a model can be replaced without a code change.
21. As a developer, I want the primary model to be `gemini-3.8-flash`, so that the newest Flash
    model is used while its quota lasts.
22. As a developer, I want `gemini-3.6-flash` as the first fallback, so that a known-working model
    absorbs the primary quota limit.
23. As a developer, I want `gemini-3.5-flash-lite` as the last fallback, so that the much larger
    lite quota is available when both Flash quotas are exhausted.
24. As a developer, I want fallback to happen only before the first token, so that an answer is
    never duplicated or restarted mid-stream.
25. As a developer, I want 429/5xx/timeouts to trigger fallback, but 400/401/404 to surface as a
    configuration error, so that a wrong key or model name is not silently masked.
26. As a developer, I want each answer log to show the model that actually answered, so that
    quota behavior is diagnosable.
27. As a developer, I want per-model thinking configuration, so that `gemini-3.5-flash-lite`
    works even though it rejects `thinking_budget`.
28. As a developer, I want the fallback adapter to sit at the existing `LLMProvider` seam, so that
    the WebSocket contract, answer pipeline and UI stay untouched.
29. As a developer, I want unit tests for success, 429, 503, timeout, failure after the first
    delta, and all-models-failed, so that the chain is deterministic without network calls.
30. As a developer, I want the deployed environment to keep `LOG_TRANSCRIPT=false`, so that
    lecture text is not written to journald by default.
31. As a developer, I want JSON logs from the systemd service, so that latency and fallback
    behavior are easy to inspect.
32. As a tester, I want a health endpoint check through the public hostname, so that I can verify
    the whole edge path, not just the local API.
33. As a tester, I want a DNS/TLS/Access checklist, so that a new environment can be verified
    consistently.
34. As a tester, I want a desktop and Android manual checklist, so that microphone, Wake Lock,
    background behavior and reconnect are verified on the real target.
35. As a tester, I want a 90-minute lecture check, so that long-session stability and latency are
    measured before inviting pilot users.
36. As a maintainer, I want the deployment artifacts in the repository, so that the server setup
    is reproducible instead of tribal knowledge.
37. As a maintainer, I want to keep the app stateless, so that Oracle VM replacement does not
    require a database migration.
38. As a maintainer, I want the PC fallback path documented, so that an Oracle problem does not
    block a lecture.

## Implementation Decisions

### Gemini model chain

- Default primary: `gemini-3.8-flash`.
- Default fallback order: `gemini-3.6-flash`, then `gemini-3.5-flash-lite`.
- Configuration:
  - `GEMINI_MODEL` — primary model.
  - `GEMINI_FALLBACK_MODELS` — comma-separated ordered list; empty disables fallback.
  - `GEMINI_TIMEOUT_SECONDS` — per-attempt timeout.
- Model capabilities:
  - `gemini-3.8-flash`, `gemini-3.6-flash`: send `ThinkingConfig(thinking_budget=0)`.
  - `gemini-3.5-flash-lite`: do not send a thinking config; the API rejects it with HTTP 400.
  - Capability selection lives in the Gemini adapter/factory, not in the answer pipeline.
- Error taxonomy at the provider seam:
  - `LLMRateLimited` for `429`.
  - `LLMUnavailable` for `5xx`, timeouts and connection failures.
  - `LLMError` for other provider failures (`400`, `401`, `403`, `404`, malformed response).
- `FallbackLLM` is a `LLMProvider` adapter wrapping an ordered list of providers. It:
  - tries providers in order;
  - switches only on `LLMRateLimited` or `LLMUnavailable`;
  - does not switch after any delta has been yielded (no duplicated answer);
  - logs the attempted model, failure reason and selected model;
  - raises the last `LLMError` when every provider fails.
- The existing `answer.started/delta/done/error` contract is unchanged. When all providers fail,
  the server sends the existing recoverable `llm_failed` error.
- `GeminiLLM` accepts an optional thinking budget so one adapter implementation covers both model
  families.
- The final answer log records the model that actually answered and how many fallbacks were used;
  answer text remains out of logs.

### Deployment topology

- Host: Oracle Cloud Always Free ARM VM, Ubuntu 24.04 or newer.
- Edge: Cloudflare Tunnel from the VM to Caddy on `127.0.0.1:8080`.
  - No inbound ports except SSH; no public Caddy listener on `0.0.0.0:80/443`.
  - Cloudflare terminates TLS and routes `sotto.xjoyken.dev` through the tunnel.
  - The same named tunnel can run on the PC as a fallback by moving the connector credentials and
    starting the local stack.
- Hostname: `sotto.xjoyken.dev`. Root `xjoyken.dev` stays free for a personal site.
- Single origin: Caddy serves the built SPA and reverse-proxies:
  - `/api/*` → `127.0.0.1:8000`
  - `/ws*` → `127.0.0.1:8000` (WebSocket upgrade)
  - all other paths → SPA `index.html` fallback.
- API process: systemd `sotto-api.service`, Uvicorn on `127.0.0.1:8000`, restart on failure.
- Environment: `/etc/sotto/sotto.env`, root-owned, mode `0600`; systemd `EnvironmentFile`.
- `ALLOWED_ORIGINS=https://sotto.xjoyken.dev` in production. The existing WebSocket/CORS
  allow-list stays enabled.
- Cloudflare Access application on `sotto.xjoyken.dev` with email OTP and an allowlist of pilot
  emails. No application-level auth is added in this iteration.
- Logs: journald; JSON formatter already used by the API. `LOG_LEVEL=info`,
  `LOG_TRANSCRIPT=false`.
- Static build: `npm ci && npm run build` on the server or uploaded from CI; Caddy root points at
  `apps/web/dist`.
- Updates: fetch the release branch, install locked dependencies, rebuild the web app, restart
  `sotto-api`, reload Caddy only when its config changes.
- Rollback: keep the previous checkout or documented commit; rebuild and restart. No database.

### Repository artifacts

- A deployment spec/runbook under `.scratch/production-deploy/`.
- A Caddyfile example.
- A systemd unit example.
- A cloudflared ingress example.
- A deploy/update script with no secrets.
- README deployment section linking to the runbook.
- Existing `README.md` remains the source for local development and provider smoke commands.

### Test seams

- Existing `LLMProvider` interface is the only new code seam for the fallback chain.
- Existing WebSocket answer tests remain the highest integration seam.
- Existing fake providers (`FakeLLM`, `FakeASR`, fake VAD) remain the test doubles.
- No new HTTP client seam is introduced; Gemini tests keep faking the SDK client.
- Deployment itself is verified manually through DNS, TLS, Access, health, browser and provider
  checks; no server-side test harness is added to the repository.

## Testing Decisions

Good tests assert externally visible behavior: ordered events, final text, error codes, and the
selected model. They do not inspect private attributes or require real network calls.

### Fallback adapter

- Primary succeeds: no fallback call, deltas and done text are unchanged.
- Primary raises `LLMRateLimited`: fallback is called and the answer completes.
- Primary raises `LLMUnavailable` (5xx/timeout): fallback is called.
- Primary raises `LLMError` (400/401/404): no fallback, error propagates.
- Primary fails after yielding one delta: no fallback, error propagates and the caller keeps the
  partial text.
- All providers fail: the final error is `LLMError`/`llm_failed`; the session remains active.
- Fallback order is exactly the configured order.
- Logs contain the attempted model, reason and selected model, but no answer text.

### Gemini adapter

- Existing streaming, prompt, timeout, 429 and 5xx tests remain.
- Thinking config is sent for 3.8/3.6 and omitted for 3.5-flash-lite.
- 429 maps to `LLMRateLimited`; 5xx/timeout map to `LLMUnavailable`; 400/404 map to `LLMError`.
- Model name comes from config, never hard-coded in the pipeline.

### WebSocket integration

- An injected fallback chain answers a question after the primary fake fails.
- All models failing produces one recoverable `llm_failed` event and `session.ended` still works.
- No WebSocket contract fixture changes are required.

### Deployment

- No automated Oracle/Cloudflare tests. Verification is the manual checklist at the end of this
  spec, plus the existing local checks.
- The public `/api/health` response must match the local response shape.

## Implementation Plan

1. **Model chain** — add error taxonomy, thinking capability, `FallbackLLM`, settings, tests, and
   README updates. Keep the existing default answer flow.
2. **Oracle base** — provision the Always Free VM, create a non-root deploy user, install Node,
   `uv`, Caddy and `cloudflared`, configure the firewall for SSH only.
3. **Origin process** — create `/opt/sotto`, build the web app, install API dependencies, create
   `/etc/sotto/sotto.env`, enable `sotto-api.service`.
4. **Edge** — create the Cloudflare named tunnel, route `sotto.xjoyken.dev` to
   `http://localhost:8080`, install the connector service, verify TLS and WebSocket upgrade.
5. **Access** — create the Cloudflare Access application and email allowlist; test authorized and
   unauthorized accounts.
6. **App verification** — run the desktop and Android checklists, including real Groq/Gemini,
   Wake Lock, background stop, reconnect, 90 minutes and logs.
7. **Fallback drill** — point the tunnel at the PC, verify the same hostname works, then point it
   back to Oracle.

## Out of Scope

- Docker, Kubernetes, Terraform and multi-region deployment.
- Automatic CI/CD deployment from GitHub Actions.
- Application-level accounts, invitations, billing or database.
- PWA manifest/service worker and installed-app behavior.
- Redis, Postgres, persistent transcript storage or analytics.
- Automatic reconnect/session recovery.
- Custom domain email or a personal site on the root domain.
- A paid Gemini tier or paid VPS.
- Slide upload/parsing and automatic question detection.

## Further Notes

- Gemini facts from the 2026-11-08 probe:
  - `gemini-2.5-flash` is unavailable to new users.
  - `gemini-3.8-flash` repeatedly returned `ReadTimeout`/`503 high demand`; keep it primary but
    expect fallback during the pilot.
  - `gemini-3.6-flash` produced a Russian answer with TTFT ~1.4 s.
  - `gemini-3.5-flash-lite` works without thinking config; TTFT ~5.4 s, so it is a last-resort
    fallback.
  - `gemma-4-31b-it` returned HTTP 500 and rejects thinking config; do not use it in the chain.
  - `gemini-3.1-flash-lite` also worked with TTFT ~1.0 s and can be evaluated later as an
    alternative lite fallback.
- Cloudflare already hosts the `xjoyken.dev` zone (`journey.ns.cloudflare.com`,
  `kyle.ns.cloudflare.com`). The root currently resolves to Cloudflare proxy addresses.
- Cloudflare Access protects the hostname before traffic reaches the tunnel; no app code change is
  required for the pilot gate.
- API keys must be rotated after being shared in chat and must exist only in the server env file.

## Manual Verification

Run these after deployment; record the date, commit, model used and measured latency.

### 1. Local checks before deployment

- [ ] `npm run lint`
- [ ] `npm run typecheck`
- [ ] `npm run test` — backend and frontend
- [ ] `npm run build`
- [ ] `uv run ruff check .`
- [ ] `uv run ruff format --check .`
- [ ] `uv run mypy .`
- [ ] `uv run pytest`

### 2. Gemini model chain

- [ ] With `GEMINI_MODEL=gemini-3.8-flash`, ask a question and confirm the answer log shows
      `model=gemini-3.8-flash` when quota is available.
- [ ] Force a fallback (temporarily set `GEMINI_MODEL` to a model that returns 429/503, or wait for
      the daily limit) and confirm the log shows the failed primary and the selected fallback.
- [ ] Confirm a 400/401/404 does not silently switch models; it should produce `llm_failed`.
- [ ] Confirm `gemini-3.5-flash-lite` works without a thinking config.
- [ ] Confirm the answer card still streams deltas and the retry button works after all models
      fail.
- [ ] Confirm `LOG_TRANSCRIPT=false` means no transcript text in `journalctl`.

### 3. DNS, TLS and edge

- [ ] `dig +short CNAME sotto.xjoyken.dev` points to the Cloudflare tunnel.
- [ ] `curl -I https://sotto.xjoyken.dev/api/health` returns HTTP 200 and the expected JSON.
- [ ] `openssl s_client -connect sotto.xjoyken.dev:443 -servername sotto.xjoyken.dev` shows a
      valid certificate.
- [ ] A WebSocket connection to `wss://sotto.xjoyken.dev/ws` reaches `session.started`.
- [ ] The origin VM exposes only SSH; port 80/443 are not publicly reachable.
- [ ] `systemctl status sotto-api caddy cloudflared` shows all active.

### 4. Cloudflare Access

- [ ] An allowlisted email receives the OTP and reaches the app.
- [ ] A non-allowlisted email is denied before the app loads.
- [ ] The access session survives a normal page reload.
- [ ] API and WebSocket requests from an allowed browser still pass the origin allow-list.

### 5. Desktop browser

- [ ] Open `https://sotto.xjoyken.dev` in Chrome/Edge, sign in through Access.
- [ ] Start a session, allow the microphone, speak, and see partial and final transcript text.
- [ ] Ask a typed question and see streamed answer deltas.
- [ ] Ask “Ответить сейчас” and confirm it uses the latest final phrase.
- [ ] Copy and close the answer card.
- [ ] Confirm Wake Lock is requested; if denied, the warning appears and the session continues.
- [ ] Stop the session; confirm the transcript clears and the start button is available.
- [ ] Kill the network briefly; confirm “Соединение потеряно” and “Начать заново”, with no
      automatic reconnect.

### 6. Android Chrome

- [ ] Open the HTTPS hostname on Android Chrome and complete Access login.
- [ ] Allow microphone access; confirm the start flow works.
- [ ] Confirm large buttons, safe-area padding, readable transcript and no horizontal scroll.
- [ ] Confirm the screen stays awake during a session; check the warning path by denying Wake Lock
      or using an unsupported browser.
- [ ] Switch tabs or lock the phone; confirm recording stops and the explanation is shown.
- [ ] Return, press “Остановить”, and start a fresh session successfully.
- [ ] Run a 90-minute lecture; record answer latency, ASR latency, crashes and battery behavior.

### 7. Long sessions and limits

- [ ] Run the backend tests that cover the 4-hour limit and 2-hour idle TTL.
- [ ] Optionally run a shortened controlled-clock session in staging; confirm `session_limit` and
      `session.ended`.
- [ ] Confirm no audio files appear on disk during or after a session.
- [ ] Confirm the API process stays within the Oracle VM memory/CPU envelope.

### 8. Fallback to PC

- [ ] Stop the Oracle connector.
- [ ] Start the same Caddy/API stack and cloudflared connector on the PC.
- [ ] Confirm the same hostname, Access policy and WebSocket flow work.
- [ ] Switch back to Oracle and confirm the hostname recovers.

### 9. Security and secrets

- [ ] `grep -R` the repository for both API keys; there are no matches.
- [ ] `/etc/sotto/sotto.env` is owned by root and mode `0600`.
- [ ] Cloudflare Access blocks public access without login.
- [ ] `LOG_TRANSCRIPT=false`; journald has no lecture text.
- [ ] Rotate the Groq and Gemini keys after the pilot setup.
- [ ] Confirm the VM firewall allows only SSH and the tunnel needs no inbound HTTP ports.

The PC fallback has its own specification: `.scratch/pc-fallback/spec.md`.
