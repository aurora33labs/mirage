# Mirage reference

Everything the [README](../README.md) leaves out: full feature list, settings, command line, API, MCP, backups and security. [Español](reference.es.md)

## Features

- **Drag & drop anything static** — folders (with subfolders and assets), `.zip`, single `.html`, or Markdown.
- **Markdown, rendered** — `.md` files are served as clean HTML (light/dark theme, table of contents, syntax
  highlighting). A folder with no `index.html` uses `index.md` or `README.md` as its home page. Add `?raw` to see the source.
- **Links that expire** — never, 1 hour, 1 day, 7 days or 30 days. Expired links answer `410 Gone` and are cleaned up automatically.
- **Versions & rollback** — re-publishing keeps the previous versions (5 by default); restore any of them in one click.
- **Password protection** per site.
- **Notes & tags** — an internal note per site (who edited it and when) and free, colored tags per space; filter the list by tag. Also from the API, CLI and MCP. Never shown on the published page.
- **Sandboxed by default** — published sites run with a `CSP: sandbox` header (opaque origin), so uploaded JavaScript can't touch the panel.
- **View counter** — counts page views (HTML navigations only), no cookies and no IPs stored.
- **Multi-user** — admin and regular users; each user manages their own sites and API tokens.
- **Invitations** — invite people by email to one or more workspaces with a role; they get a single-use link (48 h) to set their name and password. Email via Resend or SMTP, or just copy the link. "Forgot your password?" works the same way.
- **Statistics** — a GitHub-style activity map (new sites, publishes, setting changes, views), daily chart, storage used and available (per space, plus server disk for admins), most active sites and recent activity — for everything you can see, one workspace, or a single site. Views are counted per hour without storing anything about visitors.
- **Spanish & English** — panel, API errors, MCP and CLI; auto-detected from the browser/terminal, with a per-user override.
- **CLI** — single-file, zero-dependency `mirage` command (Node ≥ 20), served by your own instance.
- **MCP, local and remote** — let Claude (Claude Code, claude.ai, mobile) or any MCP client publish for you.
- **Simple JSON API** with bearer tokens.
- **Tiny footprint** — Node 24 + Hono + built-in SQLite; one container, one volume, no build step.

## Deploy on Railway

1. In Railway, create a project from this GitHub repository. It builds the `Dockerfile` and reads `railway.json`.
2. Add a volume mounted at `/data`. Without it, every redeploy erases your sites.
3. Set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (long and unique) and `TRUST_PROXY=1`.
4. Generate a public domain. `PUBLIC_URL` uses it automatically; set it yourself only for a custom domain.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `PUBLIC_URL` | `https://$RAILWAY_PUBLIC_DOMAIN`, else `http://localhost:$PORT` | Public base URL of the instance (links, served CLI, CSRF origin check). |
| `ADMIN_EMAIL` | `admin@localhost` | Email of the first admin, created on first start only. |
| `ADMIN_PASSWORD` | random, printed once | Password of the first admin. |
| `SECRET` | generated in `$DATA_DIR/secret` | HMAC secret for site-password cookies; also encrypts the SMTP password saved in the panel. |
| `APP_NAME` | `Mirage` | Instance name shown in the panel. |
| `SUPPORT_URL` | `https://ko-fi.com/aurora33` | "Support" link in the panel (never on published sites). |
| `SHOW_SUPPORT` | `true` | Set to `false` to hide the support link. |
| `MAX_UPLOAD_MB` | `100` | Maximum upload size per deploy. |
| `MAX_VERSIONS` | `5` | Previous versions kept per site (0–50). |
| `DEFAULT_EXPIRY` | `never` | Default expiry for new sites: `never`, `1h`, `1d`, `7d`, `30d`. |
| `TRASH_DAYS` | `7` | Days deleted or expired sites stay in the trash before being purged (0 = delete immediately). |
| `DEFAULT_QUOTA_MB` | _(unlimited)_ | Storage per user in MB, counting versions. Admins can override it per user. |
| `STORAGE_LIMIT_MB` | _(unlimited)_ | Most Mirage can take up on the server (every site, version and the trash). At the limit only new publishes are rejected. Admin → Storage overrides it. |
| `DISK_RESERVE_MB` | `1024` | Minimum free disk; below it publishing pauses. Admin → Storage overrides it. |
| `DEFAULT_MAX_SITES` | _(unlimited)_ | Maximum live sites per user. Admins can override it per user. |
| `RESEND_API_KEY` | _(empty)_ | Send emails (invitations, password resets) through the [Resend](https://resend.com) API. Takes precedence over the SMTP settings in *Administration → Email*. |
| `MAIL_FROM` | _(empty)_ | Sender used with Resend, e.g. `Mirage <no-reply@example.com>` (its domain must be verified in Resend). |
| `TRUST_PROXY` | _(off)_ | Set to `1` behind a reverse proxy so login rate limits use the client IP from `X-Forwarded-For`. |
| `DEFAULT_LOCALE` | `es` | Default language of the panel, API errors and MCP: `es` or `en`. Used when neither the user's preference nor the browser's `Accept-Language` matches. |
| `PORT` | `3000` | HTTP port. |
| `DATA_DIR` | `/data` | SQLite database, sites and versions. Mount a volume here and back it up. |

See [`.env.example`](../.env.example).

## CLI

Every instance serves its own CLI, preconfigured to point at itself:

```sh
curl -fsSL https://mirage.example.com/install.sh | sh   # installs ~/.local/bin/mirage (Node ≥ 20)
mirage login                                           # paste a token created at /settings/tokens
mirage publish ./dist --slug demo --expires 7d         # folder, .zip, .html, .md or any file
mirage publish notes.md --title "Meeting notes" --password s3cret
mirage list                                            # with expiry, views and versions
mirage versions demo && mirage rollback demo 2
mirage files demo | mirage open demo | mirage rm demo
mirage ws                                              # your workspaces (shared spaces), role and sites
mirage -w team publish ./dist --slug demo              # → /s/team/demo/ (or --slug team/demo)
mirage list -w team                                    # only that workspace; -w '~' = only personal sites
mirage ws create team --name "Team" --icon rocket:violet && mirage ws add team ana@example.com --role editor   # admin
mirage invite ana@example.com --ws team:editor --ws docs:viewer   # admin: single-use link (48 h), emailed if set up
mirage invites && mirage invites revoke 3
mirage stats --ws team --days 90                       # storage, activity, most active sites (also: --site SLUG, --json)
mirage publish ./dist --tag client-x --tag proposal --note "v2 for review"
mirage tag demo urgent --rm draft && mirage list --tag urgent   # tags (also: --set "a,b", --clear)
mirage tags -w team && mirage tags color urgent red    # tags of a space; color or rename them
mirage note demo "Waiting for the client's OK"         # internal note (--clear removes it)
```

`MIRAGE_URL` and `MIRAGE_TOKEN` override the saved config (`~/.config/mirage/config.json`); `MIRAGE_WORKSPACE` sets a default `-w`.
The CLI speaks Spanish or English: `MIRAGE_LANG=es|en`, otherwise it follows `LC_ALL` / `LC_MESSAGES` / `LANG`
(Spanish if it starts with `es`, English otherwise). It sends `Accept-Language`, so server errors match.

### API

```sh
curl -H "Authorization: Bearer $MIRAGE_TOKEN" -H 'Content-Type: text/html' \
  --data-binary @page.html "https://mirage.example.com/api/sites/my-page/deploy?expires=1d&tags=report,q3"
```

Bodies can be `application/zip`, `text/html` or `text/markdown`. Other endpoints: `GET /api/sites`,
`PATCH|DELETE /api/sites/:slug` (also `note`, `tags`, `add_tags`, `remove_tags`), `GET|PATCH /api/tags`, `GET /api/sites/:slug/files`, `GET /api/sites/:slug/versions`,
`POST /api/sites/:slug/rollback/:n`. Full reference: [`docs/CONTRACT.md`](CONTRACT.md).

## MCP (let your AI publish)

| Client | Setup | Can publish |
|---|---|---|
| Claude Code (local) | `claude mcp add -s user mirage -- mirage mcp` | local folders and files (`publish_path`), HTML and Markdown |
| claude.ai / Claude mobile | Settings → Connectors → add custom connector with URL `https://mirage.example.com/mcp/<token>` | HTML, Markdown and inline files |
| Other HTTP MCP clients | `POST https://mirage.example.com/mcp` with `Authorization: Bearer <token>` | same as claude.ai |

Tools: `publish_html`, `publish_markdown`, `publish_files` (remote) / `publish_path` (local), `list_sites`, `list_files`,
`update_site`, `delete_site`, `list_versions`, `rollback_site`, `list_tags`, `update_tag`, `get_stats`, `list_workspaces` (+ admin: `create_workspace`,
`set_workspace_member`, `remove_workspace_member`, `delete_workspace`). Publishing tools accept `expires`, and every
site tool accepts `workspace` to work on `/s/<workspace>/<slug>/`. Publishing and `update_site` take `tags` and `note`;
`list_sites` filters by `tag`.

Then just ask: *"Publish this report on Mirage for 7 days and give me the link."* or *"Publish it in the team workspace."* or *"Tag every client-x site as approved."*

## Recovery, backups and upgrades

`mirage-admin` runs next to the data (it works while the server is running):

```sh
docker exec mirage mirage-admin reset-password you@example.com   # prints a new password once, signs the user out
docker exec mirage mirage-admin create-admin rescue@example.com  # another admin (password generated if omitted)
docker exec mirage mirage-admin enable someone@example.com       # re-enable a disabled account
docker exec mirage mirage-admin list-users
docker exec mirage mirage-admin backup /data/backups/mirage-$(date +%F).tgz
```

From source: `DATA_DIR=./data node src/admin.ts help`. Output follows `MIRAGE_LANG` / `LANG` (es/en).

- **Backup**: `mirage-admin backup <file.tgz>` takes a consistent snapshot of the database (`VACUUM INTO`) and archives it
  with `sites/`, `versions/` and `secret`. Copy the file off the server.
- **Restore**: stop the container, extract the archive into the data directory (replacing `db.sqlite`, `sites/`,
  `versions/`, `secret`; delete any `db.sqlite-wal` / `db.sqlite-shm` left over), then start it again:
  `docker stop mirage && tar xzf backup.tgz -C /path/to/data && rm -f /path/to/data/db.sqlite-{wal,shm} && docker start mirage`.
- **Upgrade**: take a backup first, then rebuild the image from the new code (or redeploy) and recreate the container. Migrations are
  additive and run on start. `deploy/vps/deploy.sh` takes a backup automatically before replacing the container.
- `docker stop` shuts down gracefully: in-flight uploads get up to 10 s to finish.

## Security

- **Sandbox**: published sites are served with `Content-Security-Policy: sandbox …` (no `allow-same-origin`), so
  they run in an opaque origin — no access to the panel session, cookies or localStorage. Only an admin can disable it per site.
- **Same origin, no cookies leaking**: the panel and the sites share a domain, which is why the sandbox matters; the panel
  preview iframe is sandboxed too. Panel requests are protected with an `Origin` check (CSRF).
- **Passwords**: per-site password protection (scrypt hashes, signed cookies). User passwords are hashed with scrypt.
- **Tokens**: API tokens are stored hashed. The remote MCP URL `/mcp/<token>` contains the token — treat it like a password.
  Create the connector's token as **Publish only** (it can publish and replace your sites, but not delete them or change
  their settings) and give it an expiry (30 days, 90 days, 1 year). Tokens can't manage tokens, users or passwords.
- **Accounts**: admins can disable a user (no sign-in, tokens stop working, sites stay online).
- Absolute paths inside a site (`/css/app.css`) are redirected to the right site using the `Referer`.

Found a vulnerability? See [SECURITY.md](../SECURITY.md).
