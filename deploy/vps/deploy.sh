#!/usr/bin/env bash
# Deploy Mirage to a VPS over SSH: rsync the code, build the image and (re)create the container.
#
# Settings come from env vars or from deploy/vps/.env.local (git-ignored; see .env.local.example):
#   HOST       ssh target, e.g. deploy@my-server          (required)
#   APP_DIR    app directory on the server                 (default /srv/apps/mirage)
#   CONTAINER  docker container / image name               (default mirage)
#   PORT       host port bound on 127.0.0.1                (default 3002)
#
# On the server: code goes to $APP_DIR/src, data to $APP_DIR/data (volume /data),
# secrets to $APP_DIR/.env (never touched by rsync; see .env.example in the repo root).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# Local overrides (env vars already set take precedence)
if [ -f "$SCRIPT_DIR/.env.local" ]; then
  while IFS='=' read -r key val; do
    case "$key" in ''|\#*) continue ;; esac
    key="${key// /}"
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    if [ -z "${!key:-}" ]; then export "$key=$val"; fi
  done < "$SCRIPT_DIR/.env.local"
fi

HOST="${HOST:-}"
APP_DIR="${APP_DIR:-/srv/apps/mirage}"
CONTAINER="${CONTAINER:-mirage}"
PORT="${PORT:-3002}"

if [ -z "$HOST" ]; then
  echo "HOST is not set. Export HOST=user@server or create $SCRIPT_DIR/.env.local" >&2
  exit 1
fi

echo "Deploying $REPO_DIR -> $HOST:$APP_DIR (container $CONTAINER, 127.0.0.1:$PORT)"
rsync -az --delete \
  --exclude node_modules --exclude data --exclude .env --exclude .git \
  --exclude 'deploy/vps/.env.local' \
  "$REPO_DIR/" "$HOST:$APP_DIR/src/"

ssh "$HOST" APP_DIR="$APP_DIR" CONTAINER="$CONTAINER" PORT="$PORT" bash -s <<'SH'
set -euo pipefail
mkdir -p "$APP_DIR/data"
test -f "$APP_DIR/.env" || { echo "Missing $APP_DIR/.env"; exit 1; }
cd "$APP_DIR/src"
docker build -q -t "$CONTAINER:latest" .
# La caché de compilación crece en cada deploy (llegó a ~20 GB): se recorta a 2 GB. No toca contenedores ni imágenes.
docker builder prune -f --max-used-space 2gb >/dev/null 2>&1 || true
# Copia de seguridad antes de reemplazar el contenedor (si existe y su imagen ya trae mirage-admin).
# Queda en $APP_DIR/data/backups; se guardan las 5 más recientes. Un fallo solo avisa.
if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
  TS="$(date -u +%Y%m%d-%H%M%S)"
  if docker exec "$CONTAINER" mirage-admin backup "/data/backups/pre-deploy-$TS.tgz"; then
    # Rotación dentro del contenedor: los archivos son del uid de la app, no del usuario de SSH
    docker exec "$CONTAINER" sh -c 'ls -1t /data/backups/pre-deploy-*.tgz 2>/dev/null | tail -n +6 | xargs -r rm -f --' || true
  else
    echo "WARNING: pre-deploy backup failed (container stopped or image without mirage-admin); continuing" >&2
  fi
fi
docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" --restart unless-stopped \
  -p "127.0.0.1:$PORT:3000" -v "$APP_DIR/data:/data" --env-file "$APP_DIR/.env" "$CONTAINER:latest"
sleep 2
curl -fsS "http://127.0.0.1:$PORT/healthz" && echo || echo "(healthz not reachable yet)"
docker logs --tail 20 "$CONTAINER"
SH
