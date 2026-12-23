# Security Policy

## Reporting a vulnerability

Open an [issue](https://github.com/aurora33labs/mirage/issues/new) with "Security" at the start of the title.

Issues are public, so leave out passwords, tokens, private addresses and other people's data.

Include, if you can:

- the affected version (`GET /healthz` shows it) and how Mirage is deployed;
- steps to reproduce or a proof of concept;
- the impact you think it has.

We'll credit you in the release notes unless you prefer otherwise.

## Supported versions

Security fixes are released for the latest `1.x` version. Please upgrade before reporting.

## Scope notes

- Published sites are untrusted content by design: they are served with a `CSP: sandbox` header (opaque origin).
  A way to escape that sandbox, reach the panel session, or read another user's sites **is** in scope.
- The remote MCP URL `/mcp/<token>` contains an API token by design; treat it like a password.
