// Cuentas: desactivar usuarios, alcance y caducidad de tokens, perfil, avatares, mirage-admin y apagado ordenado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const ADMIN_EMAIL = 'admin@acct.local';
const ADMIN_PASSWORD = 'admin-pass-123';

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
async function code(path: string, o: Opts, status: number, errCode: string): Promise<void> {
  const r = await req(path, o);
  const text = await r.text();
  assert.equal(r.status, status, `${o.method || 'GET'} ${path} → ${r.status}: ${text.slice(0, 300)}`);
  assert.equal(JSON.parse(text).code, errCode);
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
const deploy = (slug: string, token: string) =>
  req(`/api/sites/${slug}/deploy`, { method: 'POST', token, body: page(slug), headers: { 'Content-Type': 'text/html' } });
const session = { cookie: '', origin: true };
const asAdmin = (o: Opts = {}): Opts => ({ ...session, cookie: adminCookie, ...o });
async function newToken(cookie: string, body: Record<string, unknown>): Promise<string> {
  return (await json('/api/tokens', { method: 'POST', cookie, origin: true, json: body }, 201)).token;
}
async function newUser(email: string, password: string, role = 'user'): Promise<number> {
  return (await json('/api/users', asAdmin({ method: 'POST', json: { email, password, role } }), 201)).user.id;
}
function admin(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, ['src/admin.ts', ...args], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, MIRAGE_LANG: 'en', NODE_NO_WARNINGS: '1', SECRET: 'test-secret-0123456789abcdef0123456789abcdef' },
    encoding: 'utf8',
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-acct-'));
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
  adminToken = await newToken(adminCookie, { name: 'acct' });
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

test('desactivar usuario: no entra, su token da 401, sus sitios siguen en línea; reactivar lo devuelve', async () => {
  const email = 'off@acct.local';
  const pw = 'off-pass-123';
  const id = await newUser(email, pw);
  const cookie = await login(email, pw);
  const token = await newToken(cookie, { name: 't' });
  assert.equal((await deploy('off-site', token)).status, 201);

  const r = await json(`/api/users/${id}`, asAdmin({ method: 'PATCH', json: { disabled: true } }));
  assert.equal(r.user.disabled, true);
  assert.equal(r.users.find((u: any) => u.id === id).disabled, true);
  // Sesión cerrada, token sin efecto
  assert.equal((await req('/api/me', { cookie })).status, 401);
  await code('/api/sites', { token }, 401, 'err.invalidToken');
  assert.equal((await req(`/mcp/${token}`, { method: 'POST', json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401);
  // Login: con la contraseña correcta se explica; con una incorrecta, el mensaje genérico (sin enumerar cuentas)
  const ok = await req('/login', form({ email, password: pw }));
  assert.equal(ok.status, 403);
  assert.match(await ok.text(), /class="form-error" role="alert">This account is disabled/);
  const bad = await req('/login', form({ email, password: 'wrong-pass' }));
  assert.equal(bad.status, 401);
  assert.match(await bad.text(), /class="form-error" role="alert">Incorrect email or password/);
  // El sitio sigue publicado
  assert.equal((await req('/s/off-site/')).status, 200);

  await json(`/api/users/${id}`, asAdmin({ method: 'PATCH', json: { disabled: false } }));
  assert.equal((await req('/api/sites', { token })).status, 200, 'al reactivar, sus tokens vuelven a valer');
  await login(email, pw);
});

test('desactivar: no a uno mismo; los admins desactivados no cuentan como "último admin"', async () => {
  const me = (await json('/api/me', { cookie: adminCookie })).user;
  assert.equal(me.disabled, false);
  await code(`/api/users/${me.id}`, asAdmin({ method: 'PATCH', json: { disabled: true } }), 400, 'err.cantDisableSelf');
  await code(`/api/users/${me.id}`, asAdmin({ method: 'PATCH', json: { disabled: 'yes' } }), 400, 'err.invalidField');
  // Segundo admin: se puede desactivar (queda uno activo) y, desactivado, degradar o borrar no deja sin admins
  const id = await newUser('admin2@acct.local', 'admin2-pass-1', 'admin');
  await json(`/api/users/${id}`, asAdmin({ method: 'PATCH', json: { disabled: true } }));
  await json(`/api/users/${id}`, asAdmin({ method: 'PATCH', json: { role: 'user' } }));
  await json(`/api/users/${id}`, asAdmin({ method: 'DELETE' }));
  // Un token no puede desactivar a nadie
  await code(`/api/users/${id}`, { method: 'PATCH', token: adminToken, json: { disabled: true } }, 403, 'err.sessionRequired');
});

test('token "publish": publica y lista lo suyo; no borra, no cambia ajustes, no hace rollback (API y MCP)', async () => {
  // Un usuario normal con un sitio propio
  const uid = await newUser('other@acct.local', 'other-pass-1');
  const otherCookie = await login('other@acct.local', 'other-pass-1');
  const otherToken = await newToken(otherCookie, { name: 'o' });
  assert.equal((await deploy('others-site', otherToken)).status, 201);
  assert.ok(uid);

  const pub = await newToken(adminCookie, { name: 'claude', scope: 'publish' });
  const me = await json('/api/me', { token: pub });
  assert.equal(me.scope, 'publish');
  assert.equal(me.user.role, 'user', 'actúa como usuario normal aunque el dueño sea admin');
  assert.equal((await deploy('pub-site', pub)).status, 201);
  assert.equal((await deploy('pub-site', pub)).status, 200, 'reemplazar el suyo sí');
  // Aunque el dueño sea admin, no ve ni toca sitios ajenos
  const sites = (await json('/api/sites', { token: pub })).sites.map((s: any) => s.slug);
  assert.ok(sites.includes('pub-site'));
  assert.ok(!sites.includes('others-site'), `ve sitios ajenos: ${sites}`);
  assert.equal((await deploy('others-site', pub)).status, 409);
  assert.equal((await req('/api/sites/others-site/files', { token: pub })).status, 404);
  // Lectura de lo suyo
  await json('/api/sites/pub-site/files', { token: pub });
  await json('/api/sites/pub-site/versions', { token: pub });
  // Lo prohibido
  await code('/api/sites/pub-site', { method: 'DELETE', token: pub }, 403, 'err.tokenScope');
  await code('/api/sites/pub-site', { method: 'PATCH', token: pub, json: { title: 'x' } }, 403, 'err.tokenScope');
  await code('/api/sites/pub-site/rollback/1', { method: 'POST', token: pub }, 403, 'err.tokenScope');
  await code('/api/me', { method: 'PATCH', token: pub, json: { name: 'x' } }, 403, 'err.sessionRequired');
  await code('/api/users', { token: pub }, 403, 'err.sessionRequired');
  // MCP: las herramientas de gestión no se listan y, si se llaman, dan un error traducido
  const mcp = (body: unknown) => json(`/mcp/${pub}`, { method: 'POST', json: body });
  const names = (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map((x: any) => x.name);
  assert.ok(names.includes('publish_html') && names.includes('list_sites'));
  for (const n of ['delete_site', 'update_site', 'rollback_site']) assert.ok(!names.includes(n), `${n} listado`);
  const del = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete_site', arguments: { slug: 'pub-site' } } });
  assert.equal(del.result.isError, true);
  assert.match(del.result.content[0].text, /can only publish/);
  const pubMcp = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'publish_html', arguments: { html: page('m'), slug: 'pub-mcp' } } });
  assert.ok(!pubMcp.result.isError, JSON.stringify(pubMcp));
  assert.equal((await req('/s/pub-site/')).status, 200);
  // Un token completo del mismo admin sí borra
  await json('/api/sites/pub-mcp', { method: 'DELETE', token: adminToken });
});

test('tokens: alcance y caducidad se validan, se listan y un token caducado da 401', async () => {
  await code('/api/tokens', asAdmin({ method: 'POST', json: { name: 'x', scope: 'root' } }), 400, 'err.invalidField');
  await code('/api/tokens', asAdmin({ method: 'POST', json: { name: 'x', expires: '2d' } }), 400, 'err.invalidTokenExpires');
  await code('/api/tokens', asAdmin({ method: 'POST', json: { name: 'x', expires: 'toString' } }), 400, 'err.invalidTokenExpires');
  const r = await json('/api/tokens', asAdmin({ method: 'POST', json: { name: 'short', scope: 'publish', expires: '30d' } }), 201);
  const tk = r.tokens.find((x: any) => x.name === 'short');
  assert.equal(tk.scope, 'publish');
  const days = (Date.parse(tk.expires_at) - Date.now()) / 86400e3;
  assert.ok(days > 29.9 && days < 30.1, `expires_at ${tk.expires_at}`);
  const full = r.tokens.find((x: any) => x.name === 'acct');
  assert.equal(full.scope, 'full');
  assert.equal(full.expires_at, null);
  assert.equal((await req('/api/sites', { token: r.token })).status, 200);
  // Caducar a mano (el servidor sigue en marcha: WAL)
  const sql = new DatabaseSync(join(dataDir, 'db.sqlite'));
  sql.exec('PRAGMA busy_timeout = 5000');
  sql.prepare('UPDATE api_tokens SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00Z', tk.id);
  sql.close();
  await code('/api/sites', { token: r.token }, 401, 'err.invalidToken');
  assert.equal((await req(`/mcp/${r.token}`, { method: 'POST', json: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);
});

test('perfil: nombre libre; cambiar el email exige la contraseña, formato válido y que no exista', async () => {
  const email = 'prof@acct.local';
  const pw = 'prof-pass-123';
  await newUser(email, pw);
  const cookie = await login(email, pw);
  const o = (json: unknown): Opts => ({ method: 'PATCH', cookie, origin: true, json });
  const r = await json('/api/me', o({ name: '  Ana Prof  ' }));
  assert.equal(r.user.name, 'Ana Prof');
  await code('/api/me', o({ email: 'new@acct.local' }), 400, 'err.emailNeedsPassword');
  await code('/api/me', o({ email: 'new@acct.local', currentPassword: 'wrong-one' }), 400, 'err.wrongCurrentPassword');
  await code('/api/me', o({ email: 'not-an-email', currentPassword: pw }), 400, 'err.invalidEmail');
  await code('/api/me', o({ email: ADMIN_EMAIL.toUpperCase(), currentPassword: pw }), 409, 'err.userExists');
  // Mismo email (otras mayúsculas): no pide contraseña ni cambia nada
  await json('/api/me', o({ email: 'PROF@acct.local' }));
  const ok = await json('/api/me', o({ email: 'New@Acct.local', currentPassword: pw }));
  assert.equal(ok.user.email, 'new@acct.local');
  await login('new@acct.local', pw);
  // locale sigue funcionando con sesión
  await json('/api/me', o({ locale: 'es' }));
});

test('avatar: "<id>:<color>" validado, null vuelve al determinista, se pinta en el panel', async () => {
  const o = (json: unknown): Opts => asAdmin({ method: 'PATCH', json });
  assert.equal((await json('/api/me', o({ avatar: 'cat:teal' }))).user.avatar, 'cat:teal');
  for (const bad of ['cat:pink', 'dog:teal', 'cat', 'cat:teal:x', 42, '']) await code('/api/me', o({ avatar: bad }), 400, 'err.invalidAvatar');
  const html = await (await req('/', { cookie: adminCookie })).text();
  assert.match(html, /<span class="av" data-avc="teal"/);
  assert.match(html, /<script type="application\/json" id="avatars">/);
  assert.match(html, /<style id="avatar-css">/);
  const profile = await (await req('/settings', { cookie: adminCookie })).text();
  assert.match(profile, /name="avatar" value="cat" aria-label="[^"]+" checked/);
  assert.equal((await json('/api/me', o({ avatar: null }))).user.avatar, null);
  const users = (await json('/api/users', { cookie: adminCookie })).users;
  assert.ok(users.every((u: any) => typeof u.disabled === 'boolean' && 'avatar' in u));
});

test('avatares: 10 dibujos en 3 grupos; cada color cumple 3:1 figura/fondo en claro y oscuro', async () => {
  const { AVATARS, AVATAR_COLORS, defaultAvatar, isAvatar } = await import('../src/views/avatars.ts');
  assert.equal(AVATARS.length, 10);
  const count = (g: string) => AVATARS.filter((a) => a.group === g).length;
  assert.deepEqual([count('formal'), count('semi'), count('fun')], [3, 3, 4]);
  assert.equal(Object.keys(AVATAR_COLORS).length, 8);
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  };
  for (const [name, c] of Object.entries(AVATAR_COLORS))
    for (const mode of ['light', 'dark'] as const) {
      const r = ratio(c[mode][0], c[mode][1]);
      assert.ok(r >= 3, `${name}/${mode}: ${r.toFixed(2)}`);
    }
  for (let id = 1; id < 50; id++) assert.ok(isAvatar(defaultAvatar(id)));
  assert.equal(defaultAvatar(7), defaultAvatar(7));
});

test('mirage-admin: reset-password con el servidor en marcha, list-users, enable y backup', async () => {
  const email = 'lost@acct.local';
  const id = await newUser(email, 'forgotten-pass-1');
  const cookie = await login(email, 'forgotten-pass-1');
  await json(`/api/users/${id}`, asAdmin({ method: 'PATCH', json: { disabled: true } }));

  const r = admin(['reset-password', email]);
  assert.equal(r.status, 0, r.stderr);
  const pw = /\(shown only once\): (\S+)/.exec(r.stdout)?.[1];
  assert.ok(pw && pw.length >= 20, r.stdout);
  assert.match(r.stdout, /mirage-admin enable/);
  assert.equal(admin(['enable', email]).status, 0);
  await login(email, pw);
  assert.equal((await req('/api/me', { cookie })).status, 401, 'la sesión anterior se cerró');
  assert.equal(admin(['reset-password', email, '--password', 'chosen-pass-1']).status, 0);
  await login(email, 'chosen-pass-1');
  assert.equal(admin(['reset-password', 'nobody@acct.local']).status, 1);
  assert.equal(admin(['reset-password', email, '--password', 'short']).status, 1);
  assert.equal(admin(['bogus']).status, 2);

  const ca = admin(['create-admin', 'rescue@acct.local', '--password', 'rescue-pass-1']);
  assert.equal(ca.status, 0, ca.stderr);
  await login('rescue@acct.local', 'rescue-pass-1');
  const list = admin(['list-users']);
  assert.match(list.stdout, /rescue@acct\.local\s+admin\s+active/);

  const file = join(dataDir, 'backups', 'test.tgz');
  const b = admin(['backup', file]);
  assert.equal(b.status, 0, b.stderr);
  assert.ok(existsSync(file));
  const listing = spawnSync('tar', ['tzf', file], { encoding: 'utf8' }).stdout.split('\n');
  for (const entry of ['db.sqlite', 'sites/', 'versions/']) assert.ok(listing.includes(entry), `falta ${entry}: ${listing}`);
  assert.ok(listing.some((l) => l.startsWith('sites/pub-site/')), 'incluye los archivos de los sitios');
  // La copia es una base de datos válida con los usuarios
  const out = join(dataDir, 'restore');
  spawnSync('mkdir', ['-p', out]);
  spawnSync('tar', ['xzf', file, '-C', out, 'db.sqlite']);
  const copy = new DatabaseSync(join(out, 'db.sqlite'), { readOnly: true });
  assert.ok((copy.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n >= 3);
  copy.close();
});

test('apagado ordenado: SIGTERM sale con código 0 en menos de 3 s', async () => {
  const t0 = Date.now();
  const exited = new Promise<number | null>((r) => server!.once('exit', (c) => r(c)));
  server!.kill('SIGTERM');
  const c = await Promise.race([exited, sleep(3000).then(() => 'timeout' as const)]);
  assert.notEqual(c, 'timeout', 'no salió en 3 s');
  assert.equal(c, 0);
  assert.ok(Date.now() - t0 < 3000);
  assert.match(serverLog, /\[apagado\] SIGTERM/);
});
