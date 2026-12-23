![Mirage: publish a page in seconds](docs/img/cover.png)

<p align="center"><b>English</b> · <a href="README.es.md">Español</a></p>

<p align="center"><a href="https://ko-fi.com/aurora33"><img src="https://ko-fi.com/img/githubbutton_sm.svg" alt="Support us on Ko-fi" height="36"></a></p>

# Mirage

Your own server for publishing web pages in seconds. Drop a folder, a `.zip`, an HTML or a Markdown file, or ask your AI to do it, and share the link.

![How it works: send a folder, Mirage publishes it, you share the link](docs/img/how-it-works.png)

## Install it with a prompt

Paste this into an AI agent that can run commands on your computer (Claude Code, Codex, Gemini CLI…):

```text
Install Mirage on my computer from GitHub by following https://github.com/aurora33labs/mirage/blob/main/INSTALL.md step by step. Before you run each command, tell me what it does and ask me to confirm. When you finish, open the panel and help me connect it to my AI.
```

## Install it by hand

You need [Docker](https://docs.docker.com/get-docker/) and Git. Replace the email with yours:

```bash
git clone https://github.com/aurora33labs/mirage && cd mirage
docker build -t mirage .
docker run -d --name mirage --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v mirage-data:/data \
  -e ADMIN_EMAIL=you@example.com mirage
docker logs mirage
```

The last command shows your first password. Open <http://localhost:3000>, sign in and change it.

On your computer, only you can open the links. To share them, put Mirage on the internet with [Railway](docs/reference.md#deploy-on-railway) or [your own server](deploy/vps/README.md).

## What it includes

![Features: expiring links, versions, passwords, teams, notes and tags, and statistics](docs/img/features.png)

<p align="center"><img src="docs/screenshot.png" alt="Mirage panel: pages with tags, notes, expiry and password" width="900"></p>

The panel, the command line and the MCP server speak English and Spanish.

## Connect your AI

Create a token in **Settings → Tokens**, then:

```bash
curl -fsSL http://localhost:3000/install.sh | sh
mirage login --url http://localhost:3000
claude mcp add -s user mirage -- mirage mcp
```

Then ask: *"Publish this report on Mirage for 7 days and give me the link."* For claude.ai and other agents, see [MCP](docs/reference.md#mcp-let-your-ai-publish).

## Common tasks

| I want to… | Do this |
|---|---|
| Publish from the terminal | `mirage publish ./folder --slug demo --expires 7d` |
| Go back to an earlier version | `mirage versions demo` · `mirage rollback demo 2` |
| Turn it off or on | `docker stop mirage` · `docker start mirage` |
| Reset my password | `docker exec mirage mirage-admin reset-password you@example.com` |
| Back up or update it | [INSTALL.md](INSTALL.md#update) |

## Documentation

- [INSTALL.md](INSTALL.md): step-by-step install for an AI agent
- [Reference](docs/reference.md): all features, settings, command line, API, MCP, backups and security
- [Your own server](deploy/vps/README.md): deploy over SSH
- [API contract](docs/CONTRACT.md): full technical detail
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Support the project

Mirage is free. If it is useful to you, [buy us a coffee on Ko-fi](https://ko-fi.com/aurora33).

## License

[GNU AGPL-3.0](LICENSE) © [Aurora33](https://github.com/aurora33labs). You can use, study, modify and share Mirage for free, also commercially. If you distribute a modified version **or offer it to others over a network**, you must share its complete source code under the same license.
