# Contributing to Mirage

Thanks for your interest! Bug reports, ideas and pull requests are welcome.

## Running locally

Requirements: **Node 24+** (TypeScript runs with native type-stripping — there is no build step).

```sh
npm ci
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=change-me npm run dev   # http://localhost:3000, data in ./data
```

Or with Docker: `docker build -t mirage . && docker run -p 3000:3000 -v mirage-data:/data -e ADMIN_EMAIL=you@example.com mirage`.

## Tests

```sh
npm test
```

`test/smoke.test.ts` starts the real server on a free port with a temporary `DATA_DIR` and exercises the panel login,
the API, published sites, the remote MCP endpoint, the CLI and the stdio MCP server. Please add or update a test
when you change behaviour. CI runs `npm test` and `docker build` on every push and pull request.

Quick syntax checks: `node --check cli/mirage.mjs`, `sh -n cli/install.sh`, `bash -n deploy/vps/deploy.sh`.

## Code style

- TypeScript with **erasable syntax only** (no `enum`, `namespace` or parameter properties); relative imports include
  the `.ts` extension; use `import type` for types.
- Keep dependencies minimal. The CLI (`cli/mirage.mjs`) must stay a single file with **zero dependencies** (Node ≥ 20).
  Don't change the `const DEFAULT_URL = '…';` line format in the CLI or `BASE_URL="${MIRAGE_URL:-…}"` in
  `cli/install.sh`: the server rewrites them per instance.
- Escape all HTML in views with `esc()` (`src/views/html.ts`).
- Database migrations must be additive and idempotent (`CREATE TABLE IF NOT EXISTS`, add columns only if missing).
- Never weaken the site sandbox (`CSP: sandbox` without `allow-same-origin`).
- Two-space indentation, single quotes, semicolons; keep functions small and comments short.
- Internal architecture and API contract: [`docs/CONTRACT.md`](docs/CONTRACT.md).

## Pull requests

- One focused change per PR, with a short description of what and why.
- Make sure `npm test` passes.
- For larger features, open an issue first so we can agree on the approach.
- Security issues: don't open a public issue — see [SECURITY.md](SECURITY.md).

## License of contributions

Mirage is open source under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). By submitting a contribution
(code, documentation or any other material), you agree that:

1. your contribution is licensed under the same terms as the project; and
2. you grant aurora33labs a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, modify,
   sublicense and **relicense** your contribution under any other terms, including other open-source or
   commercial licenses; and
3. you have the right to submit it (it is your own work, or you are allowed to contribute it under these terms).
