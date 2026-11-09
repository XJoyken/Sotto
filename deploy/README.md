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
- `sotto-api.service` — systemd unit for FastAPI.
- `cloudflared.yml` — named-tunnel ingress example.
- `sotto.env.example` — production environment template.
- `deploy.sh` — update, build and restart script.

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
sudo mkdir -p /opt/sotto /etc/sotto
sudo chown sotto:sotto /opt/sotto
sudo chmod 700 /etc/sotto
```

## 4. Clone and build

Until the feature branch is merged, use `feat/production-deploy`; after the merge use `main`.

```bash
sudo -u sotto git clone https://github.com/XJoyken/Sotto.git /opt/sotto
cd /opt/sotto
sudo -u sotto git checkout feat/production-deploy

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
```

The repository defaults are `GEMINI_MODEL=gemini-3.8-flash` and
`GEMINI_FALLBACK_MODELS=gemini-3.6-flash,gemini-3.5-flash-lite`, with
`GEMINI_TIMEOUT_SECONDS=10`. While the 3.8 daily quota is exhausted, run the primary as
`gemini-3.6-flash` and use `gemini-3.5-flash-lite,gemini-3.8-flash` as fallbacks; switch back to
the 3.8-first order after the quota resets. The service reads this file as root before dropping to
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

## 10. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw enable
sudo ufw status
```

Confirm the Oracle security list allows only SSH. No inbound HTTP ports are needed.

## 11. Updates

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

## 12. Rollback

No database exists, so rollback is a checkout and rebuild:

```bash
cd /opt/sotto
sudo -u sotto git checkout <previous-commit>
sudo -u sotto npm ci && sudo -u sotto npm run build
cd apps/api && sudo -u sotto uv sync --frozen
sudo systemctl restart sotto-api
```

Keep the previous commit SHA in the deploy notes. If only Caddy changed, restore the previous
`/etc/caddy/Caddyfile` and reload Caddy.

## 13. PC fallback

The detailed PC fallback spec is
[`../.scratch/pc-fallback/spec.md`](../.scratch/pc-fallback/spec.md). The short version:

The same hostname can point at a laptop:

1. Install Caddy, Node, `uv`, `cloudflared` and LibreOffice (`brew install --cask libreoffice`)
   locally.
2. Run the API on `127.0.0.1:8000` and start Caddy with the local web root:
   `SOTTO_WEB_ROOT="$PWD/apps/web/dist" caddy run --config deploy/Caddyfile`.
   For direct browser checks on `http://127.0.0.1:8080`, add it to `ALLOWED_ORIGINS`
   (`http://localhost:8080,http://127.0.0.1:8080`).
3. Copy the same tunnel credentials to the laptop and run `cloudflared tunnel run sotto`.
4. Stop the Oracle connector so only one connector is active.
5. Verify `https://sotto.xjoyken.dev/api/health` and a WebSocket session.
6. Stop the laptop connector and restart the Oracle connector when the VM is healthy again.

The Cloudflare Access policy and DNS record do not change.

## 14. Verification

```bash
systemctl status sotto-api caddy cloudflared
journalctl -u sotto-api -n 100 --no-pager
journalctl -u cloudflared -n 100 --no-pager
curl -i https://sotto.xjoyken.dev/api/health
dig +short CNAME sotto.xjoyken.dev
cloudflared tunnel info sotto
```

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
| WebSocket fails but HTTP works | Caddy `/ws*` proxy and the Cloudflare Tunnel are up; browser origin is in `ALLOWED_ORIGINS`. |
| Cloudflare shows 1033/tunnel error | `systemctl status cloudflared`; `cloudflared tunnel info sotto`. |
| Access loops or denies everyone | Policy email list and Access application hostname. |
| SPA route returns 404 | Caddy `try_files {path} /index.html` is present. |
| Material previews are missing | `soffice --version` works for the `sotto` user; `libreoffice-writer` and `libreoffice-impress` are installed; `journalctl -u sotto-api` shows preview conversion warnings. Uploads still work without previews. |
| High Gemini fallback rate | `journalctl -u sotto-api` shows `llm fallback` and selected models. |
