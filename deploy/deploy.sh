#!/usr/bin/env bash
# Update the Sotto deployment on the server. Run as the deploy user with sudo
# rights; secrets live in /etc/sotto/sotto.env and are never read by this script.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/sotto}"
BRANCH="${BRANCH:-${1:-main}}"
SUDO="${SUDO:-sudo}"

cd "$APP_DIR"

git fetch origin
git checkout "$BRANCH"
git pull --ff-only origin "$BRANCH"

npm ci
npm run build
(
	cd apps/api
	uv sync --frozen
)

"$SUDO" systemctl restart sotto-api
if [ "${RELOAD_CADDY:-0}" = "1" ]; then
	"$SUDO" caddy validate --config /etc/caddy/Caddyfile
	"$SUDO" systemctl reload caddy
fi

curl --fail --silent --show-error http://127.0.0.1:8000/api/health
echo
echo "Sotto updated to $(git rev-parse --short HEAD) on branch $BRANCH."
