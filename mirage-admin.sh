#!/bin/sh
# mirage-admin dentro de la imagen (/usr/local/bin/mirage-admin): `docker exec <contenedor> mirage-admin help`.
# docker exec entra como root: bajamos al mismo uid que el servidor (como docker-entrypoint.sh) para que la base de
# datos, las copias y el secreto no queden con dueño root.
set -e
APP_UID="${APP_UID:-1001}"
APP_GID="${APP_GID:-1001}"
cd /app
if [ "$(id -u)" = "0" ]; then
  exec setpriv --reuid="$APP_UID" --regid="$APP_GID" --clear-groups node src/admin.ts "$@"
fi
exec node src/admin.ts "$@"
