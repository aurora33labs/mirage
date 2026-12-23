# Installing Mirage: a guide for AI agents

Written for an AI agent that can run shell commands (Claude Code, Codex, Gemini CLI…). People can follow it too.

**Goal:** Mirage, built from GitHub, running in Docker at `http://localhost:3000`, with the user signed in and their AI connected.

## Rules for the agent

1. Talk to the user in their language. Before each command, say in one sentence what it does and ask for confirmation.
2. Never ask for passwords or tokens in the chat, and don't read them. When a step shows one, the user runs it in their own terminal.
3. Never delete the `mirage-data` volume: it holds every page and account.
4. If the container `mirage` already exists, it is an earlier install: go to [Update](#update).
5. Check every step before going on.

## 1. Check the requirements

```bash
docker info --format '{{.ServerVersion}}'
git --version
docker ps -a --filter name=^mirage$
```

If Docker is missing or stopped, ask the user to install or open it: <https://docs.docker.com/get-docker/>. The command line in step 5 also needs Node.js 20 or later.

## 2. Download and build it

```bash
git clone https://github.com/aurora33labs/mirage
cd mirage
docker build -t mirage .
```

## 3. Start it

Ask the user for the email of the administrator account and put it in the command:

```bash
docker run -d --name mirage --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -v mirage-data:/data \
  -e ADMIN_EMAIL=you@example.com \
  mirage
```

It is reachable only from this computer. If port 3000 is busy, change **both** values, for example `-p 127.0.0.1:9000:3000 -e PUBLIC_URL=http://localhost:9000`, and use that address from here on.

**Check:** `curl -fsS http://localhost:3000/healthz` returns `"ok":true`.

## 4. First sign-in

Mirage created a random password and wrote it in its log. Ask the user to do this themselves:

1. Run `docker logs mirage` in their own terminal and copy the password.
2. Open <http://localhost:3000>, sign in with their email and change the password in the settings.

## 5. Connect their AI

1. The user creates a token at <http://localhost:3000/settings/tokens>. **Publish only** is enough to publish and replace pages.
2. Install the `mirage` command. It goes to `~/.local/bin`; if that folder is not in the `PATH`, the installer says how to add it.

   ```bash
   curl -fsSL http://localhost:3000/install.sh | sh
   ```

3. The user runs this in their own terminal and pastes the token there:

   ```bash
   mirage login --url http://localhost:3000
   ```

4. Add it to their agent:

   ```bash
   claude mcp add -s user mirage -- mirage mcp   # Claude Code
   codex mcp add mirage -- mirage mcp            # Codex
   ```

The user has to restart their AI app to see the tools. claude.ai and the mobile app need Mirage on the internet: see [MCP](docs/reference.md#mcp-let-your-ai-publish).

## 6. Tell the user

- The panel is at <http://localhost:3000>. It starts again whenever Docker does.
- The links work only on this computer. To share them, deploy Mirage on [Railway](docs/reference.md#deploy-on-railway) or [a server](deploy/vps/README.md).
- A first request for their AI: "Publish this file on Mirage for 7 days and give me the link."
- To turn it off: `docker stop mirage`. To turn it on: `docker start mirage`.

## Update

In the `mirage` folder, make a backup, copy it out of the container and build the new version:

```bash
docker exec mirage mirage-admin backup /data/backups/before-update.tgz
docker cp mirage:/data/backups/before-update.tgz ../mirage-backup.tgz
git pull
docker build -t mirage .
```

Then replace the container. The pages stay in the `mirage-data` volume:

```bash
docker stop mirage
docker rm mirage
```

Run the command from [step 3](#3-start-it) again, with the same port and settings as before.

## Troubleshooting

| Problem | What to do |
|---|---|
| `port is already allocated` | Remove the container that didn't start (`docker rm mirage`) and use another port, as in step 3. |
| The page doesn't open | Run `docker ps -a`. The user can check `docker logs mirage`, which may show the first password. |
| Forgotten password | The user runs `docker exec mirage mirage-admin reset-password you@example.com` in their own terminal. |
| Signing in or saving is rejected | The address in the browser must match `PUBLIC_URL`. |
| The AI doesn't see the tools | Run `mirage list` to check the connection, then restart the AI app. |
| Uninstall, keeping the data | `docker stop mirage`, `docker rm mirage` and `claude mcp remove -s user mirage`. |
