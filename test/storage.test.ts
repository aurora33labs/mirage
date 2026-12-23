// Tope de almacenamiento del servidor (Administración → Almacenamiento): rechaza publicaciones que lo pasan sin
// tocar lo publicado, la papelera cuenta hasta purgarse, disco libre mínimo, solo admin con sesión, y se ve en
// Estadísticas.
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
const ADMIN_EMAIL = 'admin@storage.local';
const ADMIN_PASSWORD = 'admin-pass-123';

let server: ChildProcess | undefined;
let serverLog = '';
let dataDir = '';
let workDir = '';
let BASE = '';
let adminCookie = '';
let adminToken = '';
let userCookie = '';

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
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-storage-'));
  workDir = await mkdtemp(join(tmpdir(), 'mirage-storage-cli-'));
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
  // Usuarios por invitación (aceptada en la página, como lo haría la persona)
  for (const [email, role] of [['user@storage.local', '']]) {
    const { url } = await asAdmin('POST', '/api/invites', { email, workspaces: role ? [{ workspace: 'equipo', role }] : [], send: false }, 201);
    const r = await req(new URL(url).pathname, { method: 'POST', body: new URLSearchParams({ name: email.split('@')[0], password: 'password-123', password2: 'password-123' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 303, `aceptar ${email} → ${r.status}`);
  }
  userCookie = await loginCookie('user@storage.local', 'password-123');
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


const big = (kb: number) => `<!doctype html><title>x</title><p>${'x'.repeat(kb * 1024)}</p>`;
const MB = 1024 * 1024;

test('el tope rechaza publicaciones que lo pasan y lo publicado sigue sirviéndose', async () => {
  const r = await asAdmin('PUT', '/api/storage', { limit_mb: 1 });
  assert.equal(r.storage.limit, MB);
  await publish('uno', big(600));
  const res = await req('/api/sites/dos/deploy', { method: 'POST', cookie: adminCookie, body: big(600), headers: { 'Content-Type': 'text/html' } });
  assert.equal(res.status, 413);
  assert.equal((await res.json()).code, 'err.serverStorageFull');
  assert.equal((await fetch(`${BASE}/s/uno/`)).status, 200, 'lo publicado sigue funcionando');
  // La papelera también ocupa disco: borrar no libera hasta purgar
  await asAdmin('DELETE', '/api/sites/uno');
  const again = await req('/api/sites/dos/deploy', { method: 'POST', cookie: adminCookie, body: big(600), headers: { 'Content-Type': 'text/html' } });
  assert.equal(again.status, 413);
  const id = sqlite((d) => (d.prepare("SELECT id FROM sites WHERE deleted_slug = 'uno'").get() as { id: number }).id);
  await asAdmin('DELETE', `/api/trash/${id}`);
  await publish('dos', big(600));
  // Sin límite (0) se publica lo que sea
  await asAdmin('PUT', '/api/storage', { limit_mb: 0 });
  await publish('tres', big(600));
  const st = await asAdmin('GET', '/api/storage');
  assert.equal(st.storage.limit, null);
  assert.ok(st.storage.used >= 1.1 * MB);
});

test('disco libre mínimo: por debajo se pausan las publicaciones', async () => {
  await asAdmin('PUT', '/api/storage', { reserve_mb: 1024 * 1024 * 1024 }); // 1 PB: nunca hay tanto libre
  const res = await req('/api/sites/cuatro/deploy', { method: 'POST', cookie: adminCookie, body: big(1), headers: { 'Content-Type': 'text/html' } });
  assert.equal(res.status, 507);
  assert.equal((await res.json()).code, 'err.diskLow');
  const st = await asAdmin('GET', '/api/storage');
  assert.equal(st.storage.full, true);
  await asAdmin('PUT', '/api/storage', { reserve_mb: 0 });
  await publish('cuatro', big(1));
});

test('solo el admin con sesión configura el tope; valores inválidos → 400', async () => {
  await json('/api/storage', { method: 'PUT', token: adminToken, json: { limit_mb: 0 } }, 403);
  await json('/api/storage', { token: adminToken }, 403);
  await json('/api/storage', { method: 'PUT', cookie: userCookie, json: { limit_mb: 0 } }, 403);
  await json('/api/storage', { cookie: userCookie }, 403);
  await asAdmin('PUT', '/api/storage', { limit_mb: -1 }, 400);
  await asAdmin('PUT', '/api/storage', { reserve_mb: 'mucho' }, 400);
});

test('Estadísticas (servidor) y la pestaña de Administración muestran el tope', async () => {
  await asAdmin('PUT', '/api/storage', { limit_mb: 20 * 1024 });
  const s = await json('/api/stats', { cookie: adminCookie });
  assert.equal(s.storage.server.limit, 20 * 1024 * MB);
  assert.equal(s.storage.server.warn, false);
  const mine = await json('/api/stats', { cookie: userCookie });
  assert.equal(mine.storage.server, undefined, 'el tope del servidor es solo para el admin');
  const html = await (await req('/admin', { cookie: adminCookie })).text();
  assert.match(html, /id="apanel-storage"/);
  assert.match(html, /"limit":21474836480/);
  // Aviso al pasar el 80 %
  await asAdmin('PUT', '/api/storage', { limit_mb: 1 }); // ~1.2 MB en uso
  const w = await asAdmin('GET', '/api/storage');
  assert.equal(w.storage.warn, true);
  await asAdmin('PUT', '/api/storage', { limit_mb: 0 });
});

test('los estáticos van versionados (?v=hash) y esas URLs se guardan para siempre', async () => {
  // Sin esto, tras un despliegue Cloudflare/el navegador seguían usando el app.js anterior y el formulario de
  // Almacenamiento hacía un envío normal (recargaba la página sin guardar).
  const html = await (await req('/admin', { cookie: adminCookie })).text();
  const js = /<script src="(\/static\/app\.js\?v=[\w-]+)"/.exec(html);
  const css = /<link rel="stylesheet" href="(\/static\/app\.css\?v=[\w-]+)"/.exec(html);
  assert.ok(js && css, 'app.js y app.css con ?v=');
  const r = await fetch(BASE + js[1]);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control') || '', /immutable/);
  assert.match(await r.text(), /initStoragePanel/);
  assert.equal((await fetch(`${BASE}/static/app.js`)).headers.get('cache-control'), 'no-cache');
});
