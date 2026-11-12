# Production deployment on Oracle + Cloudflare

Target: `https://sotto.xjoyken.dev`

Traffic path:

```text
browser
  → Cloudflare Access (email OTP allowlist)
  → Cloudflare Tunnel
  → Caddy on 127.0.0.1:8080
      ├─ /api/*  → Uvicorn on 127.0.0.1:8000
      ├─ /ws*    → Uvicorn on 127.0.0.1:8000
      └─ /*      → apps/web/dist (SPA fallback)
```

Only SSH is open on the Oracle VM. Cloudflare terminates TLS and keeps the origin hidden.

Artifacts in this directory:

- `Caddyfile`: static SPA, API and WebSocket proxy. The web root defaults to
  `/opt/sotto/apps/web/dist`; set `SOTTO_WEB_ROOT` to override it, for example on the Mac fallback.
- `sotto-api.service`: systemd unit for FastAPI.
- `cloudflared.yml`: named-tunnel ingress example.
- `sotto.env.example`: production environment template.
- `deploy.sh`: update, build and restart script.

## Prerequisites

- Oracle Cloud account with an Always Free ARM VM (Ubuntu 24.04 or newer), SSH access.
- `xjoyken.dev` zone active in Cloudflare.
- Groq and Gemini API keys.
- The repository cloned on the server.
- A non-root `sotto` user for the app; `sudo` is used only for service and Caddy commands.

Material previews render the first page of PDF, PPTX and DOCX through headless LibreOffice. On a
Mac install it with the Homebrew cask:

```bash
brew install --cask libreoffice
```

On the Oracle VM the packages are installed in section 2. Without LibreOffice uploads still
succeed, but PDF, PPTX and DOCX cards simply have no preview image.

## 1. Oracle VM

1. Create an Always Free Ampere A1 instance with Ubuntu 24.04.
2. Add your SSH key and keep the default `ubuntu` user for bootstrap.
3. In the Oracle security list allow only TCP 22. Do not open 80/443; the tunnel makes
   outbound connections.
4. SSH to the VM and continue below.

## 2. Base packages

```bash
sudo apt update
sudo apt install -y caddy git curl ca-certificates

# LibreOffice renders the first-page previews for PDF, PPTX and DOCX materials.
sudo apt install -y libreoffice-writer libreoffice-impress

# uv
curl -LsSf https://astral.sh/uv/install.sh | sh
sudo install -m 0755 ~/.local/bin/uv /usr/local/bin/uv

# Node.js 22+ (the web workspace requires Node >= 20)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# cloudflared
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
  | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
  | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt update
sudo apt install -y cloudflared
```

## 3. App user and directories

```bash
sudo useradd --create-home --shell /bin/bash sotto
sudo mkdir -p /opt/sotto /etc/sotto /var/lib/sotto
sudo chown sotto:sotto /opt/sotto /var/lib/sotto
sudo chmod 700 /etc/sotto /var/lib/sotto
```

`/var/lib/sotto` holds the SQLite users database. The API creates the file with mode 0600 on the
first successful Google login.

## 4. Clone and build

```bash
sudo -u sotto git clone https://github.com/XJoyken/Sotto.git /opt/sotto
cd /opt/sotto
sudo -u sotto git checkout main

sudo -u sotto npm ci
sudo -u sotto npm run build
cd apps/api
sudo -u sotto uv sync --frozen
```

## 5. Environment file

```bash
sudo cp /opt/sotto/deploy/sotto.env.example /etc/sotto/sotto.env
sudo chmod 600 /etc/sotto/sotto.env
sudo editor /etc/sotto/sotto.env
```

Fill in real `GROQ_API_KEY` and `GEMINI_API_KEY`. Keep:

```dotenv
ALLOWED_ORIGINS=https://sotto.xjoyken.dev
LOG_LEVEL=INFO
LOG_TRANSCRIPT=false

GOOGLE_CLIENT_ID=replace-me
GOOGLE_CLIENT_SECRET=replace-me
GOOGLE_REDIRECT_URI=https://sotto.xjoyken.dev/api/auth/google/callback
SESSION_SECRET=replace-with-a-long-random-value
SESSION_COOKIE_SECURE=true
SESSION_MAX_AGE_SECONDS=2592000
SQLITE_PATH=/var/lib/sotto/sotto.db
```

Generate `SESSION_SECRET` with `openssl rand -base64 48` or `python3 -c "import secrets;
print(secrets.token_urlsafe(48))"` and never print it. The API refuses to start with the development
secret when `SESSION_COOKIE_SECURE=true`.

While the 3.8 daily quota is exhausted, run the primary as `gemini-3.6-flash` and use
`gemini-3.5-flash-lite,gemini-3.8-flash` as fallbacks; switch back to the 3.8-first order after
the quota resets. The service reads this file as root before dropping to
the `sotto` user; mode `0600` is intentional.

## 6. API service

```bash
sudo cp /opt/sotto/deploy/sotto-api.service /etc/systemd/system/sotto-api.service
sudo systemctl daemon-reload
sudo systemctl enable --now sotto-api
sudo systemctl status sotto-api
curl --fail http://127.0.0.1:8000/api/health
```

If `uv` is not at `/usr/local/bin/uv`, adjust `ExecStart` in the unit.

## 7. Caddy

```bash
sudo cp /opt/sotto/deploy/Caddyfile /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl status caddy
curl -I http://127.0.0.1:8080
```

The Caddy listener is intentionally `127.0.0.1:8080`; Cloudflare Tunnel reaches it over localhost.

## 8. Cloudflare Tunnel

Create the named tunnel once:

```bash
cloudflared tunnel login
cloudflared tunnel create sotto
```

The command prints a tunnel UUID and writes its credentials JSON under `~/.cloudflared/`. Then:

```bash
sudo mkdir -p /etc/cloudflared
sudo cp /opt/sotto/deploy/cloudflared.yml /etc/cloudflared/config.yml
sudo cp ~/.cloudflared/<TUNNEL_UUID>.json /etc/cloudflared/
sudo chmod 600 /etc/cloudflared/<TUNNEL_UUID>.json
sudo editor /etc/cloudflared/config.yml   # replace both UUID placeholders

sudo cloudflared service install
sudo systemctl enable --now cloudflared
sudo systemctl status cloudflared
sudo cloudflared tunnel info sotto
```

Route DNS:

```bash
cloudflared tunnel route dns sotto sotto.xjoyken.dev
```

This creates a proxied CNAME from `sotto.xjoyken.dev` to the tunnel. Do not create a public A
record for the VM.

## 9. Cloudflare Access

In Cloudflare Zero Trust → Access → Applications:

1. Add a self-hosted application for `sotto.xjoyken.dev`.
2. Add an allow policy with the pilot email addresses.
3. Use the built-in one-time PIN (email OTP) identity provider.
4. Keep the application session duration reasonable (for example 24 hours).
5. For automation, create Access → Service Auth → Service Token and add a `Service Auth` policy
   that includes that token; otherwise the token is authenticated but not authorized.

Use `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` with the public smoke command.

Access is a temporary outer gate. The app session already protects the lecture workspace, `/ws`
and material routes, so Access can be removed after the pilot once the Google accounts are proven.

## 10. Application accounts and Google OAuth

Sotto has two auth layers: Cloudflare Access at the edge and a Sotto login session inside the app.
The app session is required for the lecture workspace, `/ws` and the material routes. Cloudflare
Access stays as the outer pilot gate for now; the app session already protects the API and
WebSocket, so Access can be removed later.

1. In Google Cloud Console create a project and configure the OAuth consent screen in Testing
   mode. Add the owner and the pilot students as Test users.
2. Create an OAuth Client ID of type **Web application** and add these redirect URIs:
   - `https://sotto.xjoyken.dev/api/auth/google/callback`
   - `http://localhost:8080/api/auth/google/callback` for local Caddy
   - `http://localhost:5173/api/auth/google/callback` for Vite
3. Put the client ID, client secret, redirect URI, session secret, cookie secure flag and SQLite
   path into `/etc/sotto/sotto.env` (section 5). Keep the SQLite path inside `/var/lib/sotto`.
4. Restart the API and check the public config:
   ```bash
   sudo systemctl restart sotto-api
   curl -fsS http://127.0.0.1:8000/api/auth/config
   ```
   The response must be `{"google":true}`.
5. Open `/login`, sign in with a test user, and confirm `/api/auth/me` returns the profile. The
   first login creates a row in `/var/lib/sotto/sotto.db`.
6. Check logout and re-login. The same user can restore an in-memory lecture within the idle TTL;
   another user gets a new session and cannot read the first user's materials.
7. Back up the SQLite file before updates. The app creates it with mode 0600 and keeps it out of
   git. Lecture sessions stay in memory and are lost on restart.

On the Mac fallback, `./scripts/setup-google-oauth.sh` walks through the same steps, writes the
values to `$HOME/.config/sotto/sotto.env`, restarts the local API and checks `/api/auth/config`.

If `/api/auth/config` returns `{"google":false}`, the client ID or secret is missing or empty.
The login page stays usable, but the Google button is disabled. The public smoke expects a 403 on
an unauthenticated `/ws` handshake; the authenticated WebSocket is verified manually through the
login.

## 11. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw enable
sudo ufw status
```

Confirm the Oracle security list allows only SSH. No inbound HTTP ports are needed.

## 12. Updates

Grant the `sotto` user passwordless sudo only for the commands used by the deploy script:

```bash
sudo visudo -f /etc/sudoers.d/sotto-deploy
```

```sudoers
sotto ALL=(root) NOPASSWD: /bin/systemctl restart sotto-api, /bin/systemctl reload caddy, /usr/bin/caddy validate --config /etc/caddy/Caddyfile
```

Then:

```bash
cd /opt/sotto
sudo -u sotto ./deploy/deploy.sh feat/production-deploy
```

The script accepts the branch as its first argument (or `BRANCH`), installs locked dependencies,
rebuilds the SPA, restarts the API and checks the local health endpoint. Caddy is only reloaded
when `RELOAD_CADDY=1` is set; copy a changed Caddyfile to `/etc/caddy/Caddyfile` first. Secrets
are never printed.

## 13. Rollback

The SQLite users database is the only persistent data. Back it up before a rollback; lecture
sessions live in memory and are lost on restart:

```bash
sudo cp /var/lib/sotto/sotto.db /var/lib/sotto/sotto.db.backup-$(date +%F)
cd /opt/sotto
sudo -u sotto git checkout <previous-commit>
sudo -u sotto npm ci && sudo -u sotto npm run build
cd apps/api && sudo -u sotto uv sync --frozen
sudo systemctl restart sotto-api
```

Keep the previous commit SHA in the deploy notes. If only Caddy changed, restore the previous
`/etc/caddy/Caddyfile` and reload Caddy.

## 14. PC fallback

The detailed PC fallback spec is
[`../.scratch/pc-fallback/spec.md`](../.scratch/pc-fallback/spec.md). The short version:

The same hostname can point at a laptop:

1. Install Caddy, Node, `uv`, `cloudflared` and LibreOffice (`brew install --cask libreoffice`)
   locally.
2. Run the API on `127.0.0.1:8000` and start Caddy with the local web root:
   `SOTTO_WEB_ROOT="$PWD/apps/web/dist" caddy run --config deploy/Caddyfile`.
   For direct browser checks on `http://127.0.0.1:8080`, add it to `ALLOWED_ORIGINS`
   (`http://localhost:8080,http://127.0.0.1:8080`).
3. Put the same account settings in `$HOME/.config/sotto/sotto.env`:
   `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `GOOGLE_REDIRECT_URI=http://localhost:8080/api/auth/google/callback` for direct local checks or
   `https://sotto.xjoyken.dev/api/auth/google/callback` through the tunnel, `SESSION_SECRET`,
   `SQLITE_PATH="$HOME/Library/Application Support/Sotto/sotto.db"`, and
   `SESSION_COOKIE_SECURE=false` for direct HTTP or `true` behind HTTPS.
4. Copy the same tunnel credentials to the laptop and run `cloudflared tunnel run sotto`.
5. Stop the Oracle connector so only one connector is active.
6. Verify `https://sotto.xjoyken.dev/api/health`, `/api/auth/config`, the login page and the
   WebSocket auth gate.
7. Stop the laptop connector and restart the Oracle connector when the VM is healthy again.

The Cloudflare Access policy and DNS record do not change.

## 15. Verification

```bash
systemctl status sotto-api caddy cloudflared
journalctl -u sotto-api -n 100 --no-pager
journalctl -u cloudflared -n 100 --no-pager
curl -i https://sotto.xjoyken.dev/api/health
curl -i https://sotto.xjoyken.dev/api/auth/config
curl -i https://sotto.xjoyken.dev/api/auth/me
dig +short CNAME sotto.xjoyken.dev
cloudflared tunnel info sotto
```

`/api/auth/config` must report `google: true`. `/api/auth/me` returns `null` without a login
cookie, which is expected for the public check.

Run the automated public smoke from the repository root:

```bash
CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=... \
  npm run smoke:public -- --base-url https://sotto.xjoyken.dev
```

Then run the manual checklist in `.scratch/production-deploy/spec.md`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `502` from Caddy | `systemctl status sotto-api`; `curl http://127.0.0.1:8000/api/health`. |
| API exits at startup with a missing key | `/etc/sotto/sotto.env` has `GROQ_API_KEY` and/or `GEMINI_API_KEY`. |
| WebSocket returns 403 without a login | Expected: the WS requires a Sotto session. Sign in and retry. If it still fails, check the login cookie and `ALLOWED_ORIGINS`. |
| WebSocket fails while signed in | Caddy `/ws*` proxy and the Cloudflare Tunnel are up; the session cookie is `Secure` on the right host; browser origin is in `ALLOWED_ORIGINS`. |
| Google button is disabled or `/api/auth/config` says `google: false` | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are missing or empty; add them to `/etc/sotto/sotto.env` and restart the API. |
| API exits with `SESSION_SECRET must be set` | Generate a long random value, put it in `SESSION_SECRET`, and restart. |
| Cloudflare shows 1033/tunnel error | `systemctl status cloudflared`; `cloudflared tunnel info sotto`. |
| Access loops or denies everyone | Policy email list and Access application hostname. |
| SPA route returns 404 | Caddy `try_files {path} /index.html` is present. |
| SQLite users database cannot be opened | `/var/lib/sotto` exists, is owned by `sotto`, and is mode 0700; `SQLITE_PATH` points there. |
| Material previews are missing | `soffice --version` works for the `sotto` user; `libreoffice-writer` and `libreoffice-impress` are installed; `journalctl -u sotto-api` shows preview conversion warnings. Uploads still work without previews. |
| High Gemini fallback rate | `journalctl -u sotto-api` shows `llm fallback` and selected models. |
