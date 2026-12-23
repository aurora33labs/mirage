// Pruebas de endurecimiento: redirect abierto, rate limit, tokens, logs, cabeceras, sandbox y zips maliciosos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { zipSync, strToU8 } from 'fflate';

const ROOT = resolve(import.meta.dirname, '..');
const ADMIN_EMAIL = 'admin@sec.local';
const ADMIN_PASSWORD = 'admin-pass-123';
const USER_EMAIL = 'user@sec.local';
const USER_PASSWORD = 'user-pass-123';

let server: ChildProcess | undefined;
let serverLog = '';
let dataDir = '';
let BASE = '';
let adminCookie = '';
let adminToken = '';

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

type Opts = { method?: string; token?: string; cookie?: string; origin?: boolean; headers?: Record<string, string>; body?: BodyInit; json?: unknown };
async function req(path: string, o: Opts = {}): Promise<Response> {
  const headers: Record<string, string> = { 'Accept-Language': 'en', ...(o.headers || {}) };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.cookie) headers.Cookie = o.cookie;
  if (o.origin) headers.Origin = BASE;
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
const form = (o: Record<string, string>) => ({
  method: 'POST',
  origin: true,
  body: new URLSearchParams(o),
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
});
async function login(email: string, password: string): Promise<string> {
  const r = await req('/login', form({ email, password, next: '/' }));
  assert.equal(r.status, 303, `login ${email} → ${r.status}`);
  const m = /sid=([^;]+)/.exec(r.headers.get('set-cookie') || '');
  assert.ok(m);
  return `sid=${m[1]}`;
}
const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>T</title></head><body>${body}</body></html>`;
async function deploy(slug: string, token: string, body: BodyInit = page(slug), ct = 'text/html'): Promise<Response> {
  return req(`/api/sites/${slug}/deploy`, { method: 'POST', token, body, headers: { 'Content-Type': ct } });
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-sec-'));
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
  delete env.RAILWAY_PUBLIC_DOMAIN;
  delete env.NODE_TEST_CONTEXT;
  delete env.TRUST_PROXY;
  delete env.AURORA_HEALTH_TOKEN;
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
  adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  adminToken = (await json('/api/tokens', { method: 'POST', cookie: adminCookie, origin: true, json: { name: 'sec' } }, 201)).token;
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
});

test('aurora health: sin AURORA_HEALTH_TOKEN nunca entrega el detalle', async () => {
  for (const auth of ['', 'Bearer ', 'Bearer undefined']) {
    const r = await fetch(`${BASE}/api/aurora/health`, { headers: auth ? { Authorization: auth } : {} });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { status: 'ok' });
  }
});

test('login ?next: solo rutas internas (tab, //, backslash, otro origen → /)', async () => {
  for (const evil of ['/%09/evil.com', '//evil.com', '/\\evil.com', '/%0A/evil.com', '/ /evil.com', 'https://evil.com/']) {
    const r = await req(`/login?next=${evil.startsWith('/') && !evil.startsWith('//') ? evil : encodeURIComponent(evil)}`, { cookie: adminCookie });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/', `next=${evil}`);
  }
  const ok = await req('/login?next=%2Fadmin%3Ftab%3Dusers', { cookie: adminCookie });
  assert.equal(ok.headers.get('location'), '/admin?tab=users');
});

test('login: 5 fallos por cuenta → 429 aunque luego acierte; otra cuenta no se afecta', async () => {
  const email = 'victim@sec.local';
  for (let i = 0; i < 5; i++) assert.equal((await req('/login', form({ email, password: 'wrong' }))).status, 401);
  const blocked = await req('/login', form({ email, password: 'wrong' }));
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.match(await blocked.text(), /Too many failed attempts/);
  // El admin (otra cuenta, misma IP: 6 fallos < 10) sigue entrando
  await login(ADMIN_EMAIL, ADMIN_PASSWORD);
});

test('tokens: no pueden crear tokens, gestionar usuarios ni cambiar la contraseña', async () => {
  for (const [method, path, body] of [
    ['POST', '/api/tokens', { name: 'x' }],
    ['GET', '/api/tokens', undefined],
    ['GET', '/api/users', undefined],
    ['POST', '/api/me/password', { current: ADMIN_PASSWORD, password: 'whatever-123' }],
  ] as const) {
    const r = await req(path, { method, token: adminToken, json: body });
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal((await r.json()).code, 'err.sessionRequired');
  }
  // Lo de sitios sí
  await json('/api/sites', { token: adminToken });
});

test('logs: el token de /mcp/<token> no se escribe', async () => {
  const r = await req(`/mcp/${adminToken}`, { method: 'POST', json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(r.status, 200);
  await sleep(50);
  assert.ok(!serverLog.includes(adminToken), 'el token apareció en el log');
  assert.match(serverLog, /POST \/mcp\/pd_\S*… 200/);
});

test('cabeceras: CSP completo en el panel, sin HSTS en http', async () => {
  const r = await req('/login');
  const csp = r.headers.get('content-security-policy') || '';
  for (const d of ["default-src 'self'", "script-src 'self' 'sha256-", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"])
    assert.ok(csp.includes(d), `falta ${d} en ${csp}`);
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(r.headers.get('strict-transport-security'), null);
});

test('sandbox: solo sitios de un admin pueden ir sin sandbox; service workers bloqueados', async () => {
  await json('/api/users', { method: 'POST', cookie: adminCookie, origin: true, json: { email: USER_EMAIL, password: USER_PASSWORD } }, 201);
  const userCookie = await login(USER_EMAIL, USER_PASSWORD);
  const userToken = (await json('/api/tokens', { method: 'POST', cookie: userCookie, origin: true, json: { name: 'u' } }, 201)).token;
  assert.equal((await deploy('user-app', userToken)).status, 201);
  // El admin no puede quitarle el sandbox a un sitio de un usuario normal
  const deny = await req('/api/sites/user-app', { method: 'PATCH', cookie: adminCookie, origin: true, json: { sandbox: false } });
  assert.equal(deny.status, 403);
  assert.equal((await deny.json()).code, 'err.sandboxOwnerNotAdmin');
  assert.match((await req('/s/user-app/')).headers.get('content-security-policy') || '', /^sandbox /);
  // Aunque la fila diga sandbox=0 (p.ej. el dueño dejó de ser admin), se sirve con sandbox
  assert.equal((await deploy('admin-app', adminToken)).status, 201);
  const off = await json('/api/sites/admin-app', { method: 'PATCH', cookie: adminCookie, origin: true, json: { sandbox: false } });
  assert.equal(off.site.sandbox, false);
  assert.equal((await req('/s/admin-app/')).headers.get('content-security-policy'), null);
  const users = (await json('/api/users', { cookie: adminCookie })).users;
  const u = users.find((x: any) => x.email === USER_EMAIL);
  await json(`/api/users/${u.id}`, { method: 'PATCH', cookie: adminCookie, origin: true, json: { role: 'admin' } });
  const adminCookie2 = await login(USER_EMAIL, USER_PASSWORD);
  await json('/api/sites/user-app', { method: 'PATCH', cookie: adminCookie2, origin: true, json: { sandbox: false } });
  assert.equal((await req('/s/user-app/')).headers.get('content-security-policy'), null);
  await json(`/api/users/${u.id}`, { method: 'PATCH', cookie: adminCookie, origin: true, json: { role: 'user' } });
  assert.match((await req('/s/user-app/')).headers.get('content-security-policy') || '', /^sandbox /, 'al perder el rol de admin vuelve el sandbox');
  // CSP de sitios: sin allow-same-origin y con form-action
  const csp = (await req('/s/user-app/')).headers.get('content-security-policy') || '';
  assert.ok(!csp.includes('allow-same-origin'));
  assert.ok(csp.includes("form-action 'self'"));
  // Service worker
  const sw = await req('/s/user-app/sw.js', { headers: { 'Service-Worker': 'script' } });
  assert.equal(sw.status, 403);
});

test('zip: rutas con .. o absolutas se rechazan', async () => {
  for (const name of ['../evil.html', '/etc/evil.html', 'a/../../evil.html']) {
    const zip = zipSync({ [name]: strToU8('x'), 'index.html': strToU8(page('ok')) });
    const r = await deploy('zip-evil', adminToken, Buffer.from(zip), 'application/zip');
    assert.equal(r.status, 400, name);
  }
});

test('contraseña de sitio: 20 fallos → 429', async () => {
  assert.equal((await deploy('locked', adminToken)).status, 201);
  await json('/api/sites/locked', { method: 'PATCH', token: adminToken, json: { visibility: 'password', password: 'right-one' } });
  for (let i = 0; i < 20; i++) assert.equal((await req('/s/locked/__auth', form({ password: 'nope' }))).status, 401);
  const r = await req('/s/locked/__auth', form({ password: 'right-one' }));
  assert.equal(r.status, 429);
  assert.match(await r.text(), /Too many attempts/);
});

test('contraseñas: mínimo 8; cambiarla puede revocar los tokens', async () => {
  const short = await req('/api/me/password', { method: 'POST', cookie: adminCookie, origin: true, json: { current: ADMIN_PASSWORD, password: '1234567' } });
  assert.equal(short.status, 400);
  assert.equal((await short.json()).code, 'err.passwordTooShort');
  await json('/api/me/password', { method: 'POST', cookie: adminCookie, origin: true, json: { current: ADMIN_PASSWORD, password: 'new-admin-pass-1', revokeTokens: true } });
  assert.equal((await req('/api/sites', { token: adminToken })).status, 401);
});
