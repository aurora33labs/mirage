#!/bin/sh
# Si arranca como root (p.ej. Railway, que monta el volumen como root), deja /data escribible
# para el uid 1001 y baja privilegios. Si ya corre como otro usuario (docker run --user 1001), ejecuta directo.
set -e
APP_UID="${APP_UID:-1001}"
APP_GID="${APP_GID:-1001}"
DATA="${DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA"
  # Solo recorre el árbol si la raíz no es ya del usuario (evita un chown -R lento en cada arranque)
  if [ "$(stat -c %u "$DATA")" != "$APP_UID" ]; then
    chown -R "$APP_UID:$APP_GID" "$DATA"
  fi
  exec setpriv --reuid="$APP_UID" --regid="$APP_GID" --clear-groups "$@"
fi
exec "$@"
