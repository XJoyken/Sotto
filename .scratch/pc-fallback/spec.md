# Spec: PC fallback deployment for `sotto.xjoyken.dev`

**Status:** ready-for-agent
**Feature slug:** `pc-fallback`
**Created:** 2026-11-08
**Related:** `.scratch/production-deploy/spec.md`, `deploy/README.md`

## Problem Statement

The primary production target is an Oracle Cloud Always Free VM, but that VM is not available yet.
The pilot still needs a working HTTPS address that a phone can open, with microphone access,
Cloudflare Access protection and real Groq/Gemini providers.

The current `deploy/README.md` only has a short “PC fallback” paragraph. It does not specify how
the API and Caddy are supervised on a laptop, how the same Cloudflare Tunnel and Access policy are
reused, how the laptop staying awake is handled, or how to switch between Oracle and the PC without
changing the public hostname.

## Solution

Run the same single-origin stack on the user’s Mac and connect it to the same Cloudflare named
tunnel and `sotto.xjoyken.dev` hostname. Caddy serves the built web app and proxies `/api/*` and
`/ws*` to Uvicorn on localhost. Cloudflare Tunnel makes outbound connections only; the Mac exposes
no inbound HTTP ports. Cloudflare Access and DNS stay unchanged.

The PC is a manual fallback, not an automatic failover: start the Mac connector when Oracle is
unavailable, stop the Oracle connector, and reverse the switch when Oracle is healthy. No database
means switching hosts loses only in-memory sessions, which is acceptable for the walking skeleton.

## User Stories

1. As a student, I want to open the same `https://sotto.xjoyken.dev` address whether the backend is
   Oracle or the laptop, so that I do not need a second URL.
2. As a student, I want Cloudflare Access to behave the same on the fallback, so that I use the same
   email login.
3. As a student, I want microphone and WebSocket support on the fallback, so that the full lecture
   flow works.
4. As a student, I want the fallback to show the same transcript and answer UI, so that behavior does
   not depend on the host.
5. As a pilot operator, I want to start the API and Caddy on the Mac with documented commands, so
   that I can prepare a lecture without guessing.
6. As a pilot operator, I want the Mac to keep the screen and system awake during a session, so that
   the OS does not suspend the tunnel or microphone.
7. As a pilot operator, I want to know that closing the lid or sleeping the Mac stops the fallback,
   so that I do not rely on it accidentally.
8. As a pilot operator, I want to switch from Oracle to the Mac by starting one connector and
   stopping the other, so that only one backend serves the hostname.
9. As a pilot operator, I want to switch back to Oracle by reversing the same commands, so that the
   fallback is not a one-way move.
10. As a pilot operator, I want the same Cloudflare Access application and policy, so that no new
    auth setup is needed.
11. As a pilot operator, I want a local health check before exposing the fallback, so that I do not
    publish a broken API.
12. As a pilot operator, I want a public smoke command with an Access service token, so that I can
    verify the whole path.
13. As a pilot operator, I want secrets in a user-only env file outside the repository, so that API
    keys are not committed.
14. As a pilot operator, I want logs in a predictable local location, so that I can diagnose tunnel
    or API problems during a lecture.
15. As a pilot operator, I want a documented update procedure, so that a code change can be applied
    to the fallback quickly.
16. As a pilot operator, I want a rollback commit, so that a bad update does not block a lecture.
17. As a developer, I want the fallback to use the existing `SessionClient`, WebSocket contract and
    providers, so that no production-only code path appears.
18. As a developer, I want a Mac-specific Caddyfile path, so that the Oracle `/opt/sotto` path does
    not leak into the fallback.
19. As a developer, I want the same `ALLOWED_ORIGINS=https://sotto.xjoyken.dev`, so that the origin
    allow-list does not change.
20. As a developer, I want the fallback to be manual and documented, so that no hidden automatic
    failover logic is added.
21. As a tester, I want a local API check, a local Caddy check, a public health check and a public
    WebSocket check, so that each layer is verified separately.
22. As a tester, I want a desktop and Android checklist, so that microphone and Wake Lock are tested
    on the real target.
23. As a tester, I want a 90-minute lecture check on the fallback, so that laptop stability and
    latency are measured before a pilot.
24. As a tester, I want a documented switch-back test, so that Oracle recovery is proven.
25. As a maintainer, I want the fallback artifacts in the repository, so that the setup is
    reproducible and not tribal knowledge.

## Implementation Decisions

### Scope and topology

- Primary fallback platform: macOS on the user’s laptop. A Linux PC can reuse the same Caddy/API
  layout with systemd later, but macOS is the supported pilot path.
- Public hostname, DNS, Cloudflare Access policy and service token stay unchanged.
- The Mac runs:
  - Uvicorn/FastAPI on `127.0.0.1:8000`.
  - Caddy on `127.0.0.1:8080`, serving the built SPA and proxying `/api/*` and `/ws*`.
  - A cloudflared connector for the same named tunnel as Oracle.
- The Mac exposes no inbound 80/443 ports. The tunnel is outbound-only.
- There is no automatic failover, health-based routing or dual-active setup. The operator switches
  connectors manually.
- In-memory sessions are lost when switching hosts. No database is added.

### Local runtime layout

- Repository checkout: the normal developer checkout; no `/opt/sotto` dependency.
- Production-like web build: `apps/web/dist`.
- Environment file: `$HOME/.config/sotto/sotto.env`, mode `0600`, outside the repository.
- Log directory: `$HOME/Library/Logs/Sotto` (macOS), with separate API and tunnel logs, or
  `launchd`/Homebrew service logs where the supervisor provides them.
- Caddy configuration: a Mac-specific Caddyfile (or a parameterized root) pointing at the local
  `apps/web/dist`; it must not use the Oracle install path. Реализовано через переменную
  `SOTTO_WEB_ROOT` с Oracle-значением по умолчанию.
- Keep-awake: run the fallback under `caffeinate -dimsu` or document an equivalent always-on
  setting. Closing the lid or sleeping the Mac stops the service.
- The laptop must be plugged in and connected to reliable Wi-Fi for a lecture.

### Process supervision

- API: a `launchd` LaunchAgent (or a documented foreground command for a single lecture) that
  starts Uvicorn with the env file and restarts on failure.
- Caddy: Homebrew service or foreground command, bound to `127.0.0.1:8080`.
- cloudflared: `cloudflared service install`/LaunchAgent or a foreground `cloudflared tunnel run`
  command, using the same tunnel credentials.
- Foreground commands are acceptable for a one-off lecture; LaunchAgents are required for a pilot
  where the laptop is left running.
- Starting the fallback means: API healthy → Caddy healthy → cloudflared connected → public smoke.
- Stopping the fallback means: stop cloudflared first, then Caddy/API; start the Oracle connector.

### Switching procedure

- Only one connector should be active for the hostname at a time; both may technically run, but the
  operator must not assume load balancing or shared sessions.
- Oracle → Mac:
  1. Verify the Mac API and Caddy locally.
  2. Start the Mac cloudflared connector.
  3. Stop the Oracle connector.
  4. Run the public smoke and open the app.
- Mac → Oracle:
  1. Verify Oracle health.
  2. Start the Oracle connector.
  3. Stop the Mac connector.
  4. Run the public smoke again.
- DNS and Access are not changed during the switch.
- If the Mac connector is started while Oracle is still active, both connectors may appear healthy;
  this is not a supported high-availability mode.

### Secrets and security

- `GROQ_API_KEY` and `GEMINI_API_KEY` live only in `$HOME/.config/sotto/sotto.env`; never in git,
  shell history or the repository.
- The env file is readable only by the user (`0600`).
- Cloudflare Access remains the only public gate; no application-level auth is added.
- The Mac firewall may block inbound connections; only outbound tunnel traffic is required.
- No lecture audio is written to disk. Logs keep transcript text disabled by default.
- The Mac user account must be unlocked for the services to run; locking the screen is acceptable
  only if the OS keeps the session and network alive, but the app’s own microphone behavior still
  stops when the browser tab is backgrounded or the phone is locked.

### Updates and rollback

- Update: pull the selected branch, `npm ci`, `npm run build`, `uv sync --frozen`, restart the API
  and Caddy if their configuration changed.
- Rollback: check out the previous commit, rebuild, restart the API, verify local health.
- Keep the previous working commit SHA in the lecture notes.
- No database migration is required.

### Repository artifacts

- A Mac-focused runbook section with exact commands and paths.
- A Mac-specific Caddyfile example (or a parameterized version of the existing one).
- LaunchAgent examples for API and cloudflared, or foreground commands if LaunchAgents are deferred.
- A small start/stop/switch helper script that does not contain secrets.
- Links from the production spec and `deploy/README.md` to this spec.

### Test seams

- The existing public smoke command (`npm run smoke:public`) is the highest seam for HTTPS/WebSocket.
- The existing `FakeLLM`/`FakeASR` tests remain unchanged; the fallback host uses the same app.
- Local health and Caddy checks are shell-level checks; no new server test harness.
- Manual browser tests remain the only way to verify microphone, Wake Lock and Android behavior.

## Testing Decisions

- Test the public path through `npm run smoke:public` with a Cloudflare Access service token.
- Test local layers separately: `/api/health` on 8000, Caddy response on 8080, public HTTPS health,
  public WebSocket session.
- Confirm no secrets appear in git, scripts or logs.
- Run the existing backend/frontend checks before and after a fallback deploy.
- Manual checklist must cover desktop Chrome, Android Chrome, 90 minutes, background/screen lock,
  Wake Lock, connection loss and switch-back to Oracle.

## Out of Scope

- Automatic failover, health-based DNS routing, dual-active high availability.
- Windows support.
- Oracle provisioning (covered by the production spec).
- Database, session persistence or Redis.
- PWA/service worker, PiP overlay, background recording.
- A second public hostname for the fallback.
- Changes to the WebSocket contract or UI.

## Further Notes

- Oracle is currently unavailable, so the PC fallback is the immediate deployable path.
- The same named Cloudflare Tunnel can have multiple connectors, but the operator must treat the
  switch as manual and verify only one host is serving sessions.
- The laptop must stay awake and online; this is acceptable for a pilot but not a permanent
  production guarantee.
- The full production manual checklist remains in `.scratch/production-deploy/spec.md`.

## Manual Verification

### 1. Prerequisites

- [ ] `cloudflared`, `caddy`, Node, npm and `uv` are installed and on `PATH`.
- [ ] `$HOME/.config/sotto/sotto.env` exists, is mode `0600`, and has real Groq/Gemini keys.
- [ ] `ALLOWED_ORIGINS=https://sotto.xjoyken.dev`.
- [ ] The web build is current (`npm run build`).
- [ ] The Mac is plugged in, online, and set not to sleep during the lecture.

### 2. Local API

- [ ] Start Uvicorn on `127.0.0.1:8000` with the env file.
- [ ] `curl http://127.0.0.1:8000/api/health` returns `{"status":"ok",...}`.
- [ ] `npm run smoke:public -- --base-url http://127.0.0.1:8000` passes locally (without Access).

### 3. Local Caddy

- [ ] Start Caddy with the Mac Caddyfile.
- [ ] `curl -I http://127.0.0.1:8080` serves the SPA.
- [ ] `curl http://127.0.0.1:8080/api/health` proxies to the API.
- [ ] A local browser WebSocket session reaches `session.started`.

### 4. Cloudflare Tunnel

- [ ] `cloudflared tunnel run sotto` connects using the existing credentials.
- [ ] `cloudflared tunnel info sotto` shows the connector.
- [ ] `dig +short CNAME sotto.xjoyken.dev` still points at the same tunnel.
- [ ] `npm run smoke:public -- --base-url https://sotto.xjoyken.dev` passes with the Access service
      token.

### 5. Access and browser

- [ ] An allowlisted email reaches the app through Cloudflare Access.
- [ ] A non-allowlisted email is denied.
- [ ] Desktop Chrome completes microphone → transcript → answer.
- [ ] Android Chrome completes the same flow over HTTPS.
- [ ] Wake Lock warning/behavior is understood; the tab stays active and the screen stays on.

### 6. Long session and failure behavior

- [ ] Run a 90-minute lecture; record ASR latency, answer TTFT, crashes and battery/thermals.
- [ ] Lock the phone or hide the tab; confirm recording stops and the explanation appears.
- [ ] Return and start a fresh session.
- [ ] Simulate a tunnel/API drop; confirm “Соединение потеряно” and “Начать заново”.
- [ ] Confirm no audio files appear on disk.

### 7. Switch back to Oracle

- [ ] Stop the Mac cloudflared connector.
- [ ] Start and verify the Oracle connector/API.
- [ ] Run the public smoke again.
- [ ] Confirm the same hostname, Access policy and browser flow.
- [ ] Keep the Mac fallback documented for the next outage.
