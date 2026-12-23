# Deploying Mirage to your own VPS

`deploy.sh` is a small example script: it rsyncs this repo to a server over SSH, builds the
Docker image there and (re)creates the container bound to `127.0.0.1:$PORT`. Put a reverse
proxy (Caddy, nginx…) in front for TLS.

## Setup

1. On the server, create the app directory and the secrets file:
   ```sh
   mkdir -p /srv/apps/mirage/data
   cp .env.example /srv/apps/mirage/.env   # then edit: PUBLIC_URL, ADMIN_EMAIL, ADMIN_PASSWORD, SECRET…
   ```
   The container fixes permissions of `/data` on start and then drops to uid `1001`.
2. Locally, copy `deploy/vps/.env.local.example` to `deploy/vps/.env.local` (git-ignored) and set:

   | Variable    | Default            | Meaning                                  |
   |-------------|--------------------|------------------------------------------|
   | `HOST`      | — (required)       | SSH target, e.g. `deploy@my-server`      |
   | `APP_DIR`   | `/srv/apps/mirage` | App directory on the server              |
   | `CONTAINER` | `mirage`           | Docker container and image name          |
   | `PORT`      | `3002`             | Host port bound on `127.0.0.1`           |

   Variables exported in your shell override the file.
3. Deploy: `./deploy/vps/deploy.sh`

Layout on the server: code in `$APP_DIR/src`, data (SQLite + sites + versions) in `$APP_DIR/data`,
secrets in `$APP_DIR/.env`.

## Recovery, backups and upgrades

Locked out? Run the recovery CLI inside the container (`$CONTAINER`, `mirage` by default — e.g. `docker exec docs …`
if you named it `docs`):

```sh
docker exec mirage mirage-admin reset-password you@example.com   # new password printed once; sessions closed
docker exec mirage mirage-admin enable you@example.com           # if the account was disabled
docker exec mirage mirage-admin help
```

- **Automatic backup on deploy**: before replacing the container, `deploy.sh` runs
  `docker exec $CONTAINER mirage-admin backup /data/backups/pre-deploy-<UTC timestamp>.tgz` and keeps the 5 most recent
  (in `$APP_DIR/data/backups`). If the container is missing or its image predates `mirage-admin`, it warns and continues.
- **Manual backup**: `docker exec mirage mirage-admin backup /data/backups/manual-$(date +%F).tgz` — a consistent
  snapshot (`VACUUM INTO`) of the database plus `sites/`, `versions/` and `secret`. Copy it off the server too.
- **Restore**: stop the container, extract into the data dir, remove stale WAL files, start:
  ```sh
  docker stop mirage
  sudo tar xzf /srv/apps/mirage/data/backups/pre-deploy-….tgz -C /srv/apps/mirage/data
  sudo rm -f /srv/apps/mirage/data/db.sqlite-wal /srv/apps/mirage/data/db.sqlite-shm
  docker start mirage    # the entrypoint fixes ownership of /data
  ```
- **Upgrade**: `./deploy/vps/deploy.sh` (backs up first). Migrations are additive and run on start; `docker stop`
  gives in-flight requests up to 10 s to finish.

## Caddy example

```caddyfile
mirage.example.com {
	request_body {
		max_size 100MB   # keep in sync with MAX_UPLOAD_MB
	}
	reverse_proxy 127.0.0.1:3002
}
```

If you put Cloudflare (or another proxy) in front, remember its own upload limit
(100 MB on the free plan).
