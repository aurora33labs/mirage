// Estadísticas: eventos por acción (publicar, renombrar, borrar, restaurar…), vistas por hora sin datos del
// visitante, permisos por alcance (todo / Personal / workspace / sitio), disco solo para el admin, zona horaria,
// relleno único del historial, página /stats, MCP get_stats y `mirage stats`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'cli', 'mirage.mjs');
const ADMIN_EMAIL = 'admin@stats.local';
const ADMIN_PASSWORD = 'admin-pass-123';

let server: ChildProcess | undefined;
let serverLog = '';
let dataDir = '';
let workDir = '';
let BASE = '';
let adminCookie = '';
let adminToken = '';
let editorCookie = '';
let viewerCookie = '';
let outsiderCookie = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => res(port));
    });
  });
}
type Opts = { method?: string; token?: string; cookie?: string; headers?: Record<string, string>; body?: BodyInit; json?: unknown };
async function req(path: string, o: Opts = {}): Promise<Response> {
  const headers: Record<string, string> = { 'Accept-Language': 'en', Origin: BASE, ...(o.headers || {}) };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.cookie) headers.Cookie = o.cookie;
  let body = o.body;
  if (o.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(o.json);
  }
  return fetch(BASE + path, { method: o.method || 'GET', headers, body, redirect: 'manual' });
}
async function json(path: string, o: Opts = {}, expect = 200): Promise<any> {
  const r = await req(path, o);
  const text = await r.text();
  assert.equal(r.status, expect, `${o.method || 'GET'} ${path} → ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}
const asAdmin = (method: string, path: string, body?: unknown, expect = 200) => json(path, { method, cookie: adminCookie, ...(body === undefined ? {} : { json: body }) }, expect);
async function loginCookie(email: string, password: string): Promise<string> {
  const r = await req('/login', { method: 'POST', body: new URLSearchParams({ email, password, next: '/' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 303, `login ${email} → ${r.status}`);
  return /sid=([^;]+)/.exec(r.headers.get('set-cookie') || '')![0];
}
async function publish(slug: string, html: string, cookie = adminCookie, expect = 200): Promise<any> {
  const r = await req(`/api/sites/${encodeURIComponent(slug)}/deploy`, { method: 'POST', cookie, body: html, headers: { 'Content-Type': 'text/html' } });
  const text = await r.text();
  assert.ok(r.status === expect || (expect === 200 && r.status === 201), `deploy ${slug} → ${r.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}
function sqlite<T>(fn: (db: DatabaseSync) => T, dir = dataDir): T {
  const d = new DatabaseSync(join(dir, 'db.sqlite'));
  try {
    d.exec('PRAGMA busy_timeout = 5000;');
    return fn(d);
  } finally {
    d.close();
  }
}
const eventsOf = (slugLike: string) =>
  sqlite((d) => d.prepare('SELECT type FROM events WHERE site_slug LIKE ? ORDER BY id').all(slugLike) as { type: string }[]).map((r) => r.type);
const view = (path: string) => fetch(BASE + path, { headers: { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' } }).then((r) => r.text());
function cli(args: string[], env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((res) => {
    execFile(process.execPath, [CLI, ...args], { cwd: workDir, env: { ...process.env, HOME: workDir, XDG_CONFIG_HOME: workDir, MIRAGE_URL: BASE, MIRAGE_TOKEN: adminToken, LANG: 'en_US.UTF-8', NO_COLOR: '1', ...env } }, (err, stdout, stderr) =>
      res({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr }),
    );
  });
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-stats-'));
  workDir = await mkdtemp(join(tmpdir(), 'mirage-stats-cli-'));
  const port = await freePort();
  BASE = `http://localhost:${port}`;
  const env: Record<string, string | undefined> = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: dataDir,
    PUBLIC_URL: BASE,
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    NODE_NO_WARNINGS: '1',
  };
  for (const k of ['RAILWAY_PUBLIC_DOMAIN', 'NODE_TEST_CONTEXT', 'TRUST_PROXY', 'RESEND_API_KEY', 'MAIL_FROM']) delete env[k];
  server = spawn(process.execPath, ['src/server.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.on('data', (d) => (serverLog += d));
  server.stderr!.on('data', (d) => (serverLog += d));
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`El servidor terminó:\n${serverLog}`);
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`El servidor no arrancó:\n${serverLog}`);
    await sleep(150);
  }
  adminCookie = await loginCookie(ADMIN_EMAIL, ADMIN_PASSWORD);
  adminToken = (await asAdmin('POST', '/api/tokens', { name: 'stats' }, 201)).token;
  await asAdmin('POST', '/api/workspaces', { slug: 'equipo', name: 'Equipo' }, 201);
  // Usuarios por invitación (aceptada en la página, como lo haría la persona)
  for (const [email, role] of [['editor@stats.local', 'editor'], ['viewer@stats.local', 'viewer'], ['outsider@stats.local', '']]) {
    const { url } = await asAdmin('POST', '/api/invites', { email, workspaces: role ? [{ workspace: 'equipo', role }] : [], send: false }, 201);
    const r = await req(new URL(url).pathname, { method: 'POST', body: new URLSearchParams({ name: email.split('@')[0], password: 'password-123', password2: 'password-123' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 303, `aceptar ${email} → ${r.status}`);
  }
  editorCookie = await loginCookie('editor@stats.local', 'password-123');
  viewerCookie = await loginCookie('viewer@stats.local', 'password-123');
  outsiderCookie = await loginCookie('outsider@stats.local', 'password-123');
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server!.once('exit', r));
    server.kill('SIGTERM');
    await Promise.race([exited, sleep(3000)]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  if (process.env.MIRAGE_TEST_LOG) console.log(serverLog);
  await rm(dataDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });
});

test('cada acción sobre un sitio deja su evento', async () => {
  await publish('informe', '<h1>v1</h1>');
  await publish('informe', '<h1>v2</h1>');
  await asAdmin('PATCH', '/api/sites/informe', { title: 'Informe trimestral' });
  await asAdmin('PATCH', '/api/sites/informe', { title: 'Informe trimestral' }); // sin cambios: no cuenta
  await asAdmin('PATCH', '/api/sites/informe', { slug: 'informe-q3' });
  await asAdmin('POST', '/api/sites/informe-q3/rollback/1');
  await asAdmin('DELETE', '/api/sites/informe-q3');
  const trashId = sqlite((d) => (d.prepare("SELECT id FROM sites WHERE deleted_slug = 'informe-q3'").get() as { id: number }).id);
  await asAdmin('POST', `/api/trash/${trashId}/restore`, {});
  assert.deepEqual(eventsOf('informe%'), ['create', 'publish', 'settings', 'rename', 'rollback', 'delete', 'restore']);
  const meta = sqlite((d) => d.prepare("SELECT meta FROM events WHERE type = 'rename'").get() as { meta: string });
  assert.deepEqual(JSON.parse(meta.meta), { from: 'informe', to: 'informe-q3' });
  // El actor es quien hizo la acción
  const actors = sqlite((d) => d.prepare("SELECT DISTINCT actor_id FROM events WHERE site_slug LIKE 'informe%'").all() as { actor_id: number }[]);
  assert.equal(actors.length, 1);
});

test('las vistas se cuentan por hora (solo navegaciones) y sin datos del visitante', async () => {
  await publish('vistas', '<!doctype html><title>V</title><link rel="stylesheet" href="a.css"><p>hola</p>');
  await view('/s/vistas/');
  await view('/s/vistas/');
  await fetch(`${BASE}/s/vistas/`, { headers: { 'Sec-Fetch-Dest': 'iframe' } }); // no es navegación: no cuenta
  const rows = sqlite((d) => d.prepare("SELECT v.* FROM site_views_hourly v JOIN sites s ON s.id = v.site_id WHERE s.slug = 'vistas'").all() as Record<string, unknown>[]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].n, 2);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['hour', 'n', 'site_id']);
  const s = await json('/api/stats?site=vistas&days=30', { cookie: adminCookie });
  assert.equal(s.totals.period.views, 2);
  assert.equal(s.daily.reduce((a: number, d: { views: number }) => a + d.views, 0), 2);
});

test('alcance y permisos: workspace, Personal, todo y sitio', async () => {
  await publish('equipo/landing', '<h1>landing</h1>', editorCookie);
  await view('/s/equipo/landing/');
  // Editor y lector del workspace lo ven
  for (const cookie of [editorCookie, viewerCookie]) {
    const s = await json('/api/stats?workspace=equipo', { cookie });
    assert.equal(s.scope.kind, 'workspace');
    assert.equal(s.totals.sites, 1);
    assert.equal(s.top[0].slug, 'equipo/landing');
    assert.equal(s.top[0].views, 1);
    assert.equal(s.recent[0].type, 'create');
    assert.equal(s.recent[0].actor.email, 'editor@stats.local');
    assert.equal(s.storage.disk, undefined, 'el disco del servidor es solo para el admin');
  }
  // Quien no es miembro: 404 (no se revela que existe), igual para un sitio ajeno
  await json('/api/stats?workspace=equipo', { cookie: outsiderCookie }, 404);
  await json('/api/stats?site=equipo/landing', { cookie: outsiderCookie }, 404);
  await json('/api/stats?site=informe-q3', { cookie: editorCookie }, 404);
  // «Todo» del lector = su Personal (vacío) + el workspace; no ve los sitios personales del admin
  const all = await json('/api/stats', { cookie: viewerCookie });
  assert.equal(all.scope.kind, 'all');
  assert.equal(all.totals.sites, 1);
  assert.ok(all.storage.spaces.some((x: { slug: string | null }) => x.slug === 'equipo'));
  const personal = await json('/api/stats?workspace=personal', { cookie: viewerCookie });
  assert.equal(personal.totals.sites, 0);
  // El admin ve todo el servidor y el disco
  const server = await json('/api/stats', { cookie: adminCookie });
  assert.ok(server.totals.sites >= 3);
  assert.ok(server.storage.disk && server.storage.disk.total > 0 && server.storage.disk.free > 0);
  assert.ok(server.storage.used > 0);
  // Por sitio: versiones guardadas
  const site = await json('/api/stats?site=informe-q3', { cookie: adminCookie });
  assert.equal(site.scope.kind, 'site');
  assert.ok(Array.isArray(site.versions) && site.versions.length >= 1);
  // Un token de solo publicar puede leer estadísticas (GET)
  const pub = (await asAdmin('POST', '/api/tokens', { name: 'pub', scope: 'publish' }, 201)).token;
  await json('/api/stats', { token: pub });
});

test('el día se agrupa en la zona horaria de quien mira', async () => {
  // Un evento a las 03:00 UTC cae el día anterior en UTC-6 y el mismo día en UTC+0
  const id = sqlite((d) => (d.prepare("SELECT id FROM sites WHERE slug = 'vistas'").get() as { id: number }).id);
  const yesterdayUtc = new Date(Date.now() - 86400_000);
  const day = yesterdayUtc.toISOString().slice(0, 10);
  sqlite((d) => d.prepare("INSERT INTO events (at, type, site_id, site_slug, owner_id, actor_id) VALUES (?, 'settings', ?, 'vistas', 1, 1)").run(`${day}T03:00:00Z`, id));
  const utc = await json('/api/stats?site=vistas&tz=0', { cookie: adminCookie });
  const mx = await json('/api/stats?site=vistas&tz=-360', { cookie: adminCookie });
  const dayBefore = new Date(Date.parse(`${day}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
  assert.equal(utc.daily.find((r: { day: string }) => r.day === day)?.config, 1);
  assert.equal(mx.daily.find((r: { day: string }) => r.day === dayBefore)?.config, 1);
});

test('el relleno del historial es único e idempotente', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mirage-stats-bf-'));
  try {
    const script = `
      const db = await import(${JSON.stringify(join(ROOT, 'src', 'db.ts'))});
      db.db.prepare("INSERT INTO users (email, pass_hash) VALUES ('a@b.c', 'x')").run();
      db.db.prepare("INSERT INTO sites (slug, owner_id, title, size, files, created_at, updated_at) VALUES ('viejo', 1, 'Viejo', 10, 1, '2026-01-01T10:00:00Z', '2026-03-01T10:00:00Z')").run();
      db.db.prepare("INSERT INTO site_versions (site_id, n, size, files, created_at) VALUES (1, 1, 5, 1, '2026-02-01T10:00:00Z')").run();
      db.db.prepare("INSERT INTO sites (slug, owner_id, title, size, files, created_at, updated_at, deleted_at, deleted_reason, deleted_slug) VALUES ('~2', 1, 'Borrado', 1, 1, '2026-01-05T10:00:00Z', '2026-01-05T10:00:00Z', '2026-01-10T10:00:00Z', 'expired', 'borrado')").run();
      const a = db.backfillEvents();
      const b = db.backfillEvents();
      const rows = db.db.prepare('SELECT type, site_slug, at FROM events ORDER BY at').all();
      console.log(JSON.stringify({ a, b, rows }));
    `;
    const out = await new Promise<string>((res, rej) =>
      execFile(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, DATA_DIR: dir, NODE_NO_WARNINGS: '1' } }, (err, stdout, stderr) => (err ? rej(new Error(stderr)) : res(stdout))),
    );
    const r = JSON.parse(out.trim().split('\n').pop()!);
    assert.equal(r.a, 5);
    assert.equal(r.b, 0);
    assert.deepEqual(
      r.rows.map((x: { type: string; site_slug: string }) => `${x.type}:${x.site_slug}`),
      ['create:viejo', 'create:borrado', 'expire:borrado', 'publish:viejo', 'publish:viejo'],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('página /stats, MCP get_stats y mirage stats', async () => {
  const page = await req('/stats', { cookie: viewerCookie });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /id="stats-heatmap"/);
  assert.match(html, /value="equipo"/);
  assert.doesNotMatch(html, /Whole server/, 'solo el admin ve «Todo el servidor»');
  assert.match(await (await req('/stats', { cookie: adminCookie })).text(), /Whole server/);
  // MCP
  const mcp = await json('/mcp', {
    method: 'POST',
    token: adminToken,
    headers: { Accept: 'application/json, text/event-stream' },
    json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_stats', arguments: { workspace: 'equipo' } } },
  });
  const text = mcp.result.content[0].text as string;
  assert.match(text, /Statistics · Equipo · last 30 days/);
  assert.match(text, /equipo\/landing: 1 views/);
  // CLI
  const r = await cli(['stats', '--ws', 'equipo']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Equipo/);
  assert.match(r.stdout, /equipo\/landing/);
  const j = await cli(['stats', '--site', 'vistas', '--json']);
  assert.equal(j.code, 0, j.stderr);
  assert.equal(JSON.parse(j.stdout).scope.kind, 'site');
});
