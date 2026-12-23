// Pruebas de papelera, expiración con fecha ISO, descarga .zip (API y CLI) y cuotas.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'cli', 'mirage.mjs');
const ADMIN_EMAIL = 'admin@feat.local';
const ADMIN_PASSWORD = 'admin-pass-123';
const USER_EMAIL = 'user@feat.local';
const USER_PASSWORD = 'user-pass-123';

let server: ChildProcess | undefined;
let serverLog = '';
let dataDir = '';
let workDir = '';
let PORT = 0;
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
async function deploy(slug: string, token: string, body: BodyInit = page(slug), ct = 'text/html', query = ''): Promise<Response> {
  return req(`/api/sites/${slug}/deploy${query}`, { method: 'POST', token, body, headers: { 'Content-Type': ct } });
}
async function deployOk(slug: string, token: string, body: BodyInit = page(slug), ct = 'text/html', query = ''): Promise<any> {
  const r = await deploy(slug, token, body, ct, query);
  const text = await r.text();
  assert.ok(r.status === 200 || r.status === 201, `deploy ${slug} → ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
async function trashOf(token: string): Promise<any[]> {
  return (await json('/api/trash', { token })).trash;
}
function sqlite<T>(fn: (db: DatabaseSync) => T): T {
  const d = new DatabaseSync(join(dataDir, 'db.sqlite'));
  try {
    d.exec('PRAGMA busy_timeout = 5000;');
    return fn(d);
  } finally {
    d.close();
  }
}
const exists = (p: string) => stat(p).then(() => true, () => false);

async function startServer(): Promise<void> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    PORT: String(PORT),
    DATA_DIR: dataDir,
    PUBLIC_URL: BASE,
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    NODE_NO_WARNINGS: '1',
  };
  for (const k of ['RAILWAY_PUBLIC_DOMAIN', 'NODE_TEST_CONTEXT', 'TRUST_PROXY', 'TRASH_DAYS', 'DEFAULT_QUOTA_MB', 'DEFAULT_MAX_SITES', 'DEFAULT_EXPIRY', 'MAX_VERSIONS'])
    delete env[k];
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
}
async function stopServer(): Promise<void> {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server!.once('exit', r));
    server.kill('SIGTERM');
    await Promise.race([exited, sleep(3000)]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
}

function cli(...args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((res, rej) => {
    const env = { ...process.env, MIRAGE_URL: BASE, MIRAGE_TOKEN: adminToken, MIRAGE_LANG: 'en', HOME: workDir };
    delete env.NODE_TEST_CONTEXT;
    execFile(process.execPath, [CLI, ...args], { env, cwd: workDir }, (err, stdout, stderr) =>
      err ? rej(Object.assign(err, { stdout, stderr })) : res({ stdout, stderr }),
    );
  });
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-feat-'));
  workDir = await mkdtemp(join(tmpdir(), 'mirage-feat-cli-'));
  PORT = await freePort();
  BASE = `http://localhost:${PORT}`;
  await startServer();
  adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  adminToken = (await json('/api/tokens', { method: 'POST', cookie: adminCookie, origin: true, json: { name: 'feat' } }, 201)).token;
});

after(async () => {
  await stopServer();
  if (process.env.MIRAGE_TEST_LOG) console.log(serverLog);
  await rm(dataDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });
});

test('papelera: borrar → papelera (404) → restaurar (200, con versiones)', async () => {
  await deployOk('tr1', adminToken, page('<p>uno</p>'));
  await deployOk('tr1', adminToken, page('<p>dos</p>')); // deja v1
  const del = await json('/api/sites/tr1', { method: 'DELETE', token: adminToken });
  assert.equal(del.trash_days, 7);
  assert.equal((await req('/s/tr1/')).status, 404);
  const { sites } = await json('/api/sites', { token: adminToken });
  assert.ok(!sites.some((s: any) => s.slug === 'tr1'), 'un sitio en la papelera no se lista');
  const item = (await trashOf(adminToken)).find((x) => x.slug === 'tr1');
  assert.ok(item, 'tr1 debería estar en la papelera');
  assert.equal(item.deleted_reason, 'user');
  assert.equal(item.versions, 1);
  const days = (Date.parse(item.purge_at) - Date.parse(item.deleted_at)) / 86400_000;
  assert.equal(Math.round(days), 7);
  assert.ok(await exists(join(dataDir, 'trash', String(item.id), 'current', 'index.html')));
  assert.ok(!(await exists(join(dataDir, 'sites', 'tr1'))));

  const r = await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: adminToken });
  assert.equal(r.site.slug, 'tr1');
  const live = await req('/s/tr1/');
  assert.equal(live.status, 200);
  assert.match(await live.text(), /dos/);
  assert.equal((await json('/api/sites/tr1/versions', { token: adminToken })).versions.length, 1);
  assert.ok(!(await trashOf(adminToken)).some((x) => x.id === item.id));
  assert.ok(!(await exists(join(dataDir, 'trash', String(item.id)))));
});

test('papelera: el slug queda libre; restaurar con el slug ocupado → 409 + pista; con otro slug → 200', async () => {
  await deployOk('tr2', adminToken, page('<p>viejo</p>'));
  await json('/api/sites/tr2', { method: 'DELETE', token: adminToken });
  const again = await deploy('tr2', adminToken, page('<p>nuevo</p>'));
  assert.equal(again.status, 201, 'el slug debería estar libre mientras el sitio está en la papelera');
  const item = (await trashOf(adminToken)).find((x) => x.slug === 'tr2');
  const conflict = await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: adminToken }, 409);
  assert.equal(conflict.code, 'err.slugTaken');
  assert.match(conflict.hint, /different one/);
  const bad = await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: adminToken, json: { slug: 'No Valido' } }, 400);
  assert.equal(bad.code, 'err.invalidSlug');
  const ok = await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: adminToken, json: { slug: 'tr2-old' } });
  assert.equal(ok.site.slug, 'tr2-old');
  assert.match(await (await req('/s/tr2-old/')).text(), /viejo/);
  assert.match(await (await req('/s/tr2/')).text(), /nuevo/);
});

test('papelera: purgar borra fila y archivos; otro usuario no la ve ni la toca', async () => {
  await deployOk('tr3', adminToken);
  await json('/api/sites/tr3', { method: 'DELETE', token: adminToken });
  const item = (await trashOf(adminToken)).find((x) => x.slug === 'tr3');
  // Usuario normal (sin acceso)
  await json('/api/users', { method: 'POST', cookie: adminCookie, origin: true, json: { email: USER_EMAIL, password: USER_PASSWORD } }, 201);
  const userCookie = await login(USER_EMAIL, USER_PASSWORD);
  const userToken = (await json('/api/tokens', { method: 'POST', cookie: userCookie, origin: true, json: { name: 'u' } }, 201)).token;
  assert.ok(!(await trashOf(userToken)).some((x) => x.id === item.id));
  assert.equal((await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: userToken }, 404)).code, 'err.trashNotFound');
  await json(`/api/trash/${item.id}`, { method: 'DELETE', token: userToken }, 404);

  await json(`/api/trash/${item.id}`, { method: 'DELETE', token: adminToken });
  assert.ok(!(await trashOf(adminToken)).some((x) => x.id === item.id));
  assert.ok(!(await exists(join(dataDir, 'trash', String(item.id)))));
  await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: adminToken }, 404);
  // MCP: el texto avisa de la papelera
  await deployOk('tr4', adminToken);
  const mcp = await json('/mcp', { method: 'POST', token: adminToken, json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delete_site', arguments: { slug: 'tr4' } } } });
  assert.match(mcp.result.content[0].text, /Moved to the trash: tr4.*7 days/);
});

test('expiración: fecha ISO futura se acepta; pasada, > 1 año o inválida → 400', async () => {
  await deployOk('iso', adminToken);
  const at = new Date(Date.now() + 3 * 86400_000);
  at.setUTCSeconds(0, 0);
  const iso = at.toISOString();
  const r = await json('/api/sites/iso', { method: 'PATCH', token: adminToken, json: { expires: iso } });
  assert.equal(r.site.expires_at, iso.replace('.000Z', 'Z'));
  // Con zona horaria: se normaliza a UTC
  const local = '2099-01-01T10:00:00+02:00';
  assert.equal((await json('/api/sites/iso', { method: 'PATCH', token: adminToken, json: { expires: local } }, 400)).code, 'err.expiresTooFar');
  const inTwoDays = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 16) + '+00:00';
  const tz = await json('/api/sites/iso', { method: 'PATCH', token: adminToken, json: { expires: inTwoDays } });
  assert.equal(tz.site.expires_at, inTwoDays.replace('+00:00', ':00Z'));
  assert.equal((await json('/api/sites/iso', { method: 'PATCH', token: adminToken, json: { expires: '2001-01-01T00:00:00Z' } }, 400)).code, 'err.expiresPast');
  const far = new Date(Date.now() + 400 * 86400_000).toISOString();
  assert.equal((await json('/api/sites/iso', { method: 'PATCH', token: adminToken, json: { expires: far } }, 400)).code, 'err.expiresTooFar');
  const bad = await json('/api/sites/iso', { method: 'PATCH', token: adminToken, json: { expires: 'mañana' } }, 400);
  assert.equal(bad.code, 'err.invalidExpires');
  assert.match(bad.error, /ISO 8601/);
  // Las palabras clave siguen funcionando, y deploy acepta la fecha en ?expires=
  assert.equal((await json('/api/sites/iso', { method: 'PATCH', token: adminToken, json: { expires: 'never' } })).site.expires_at, null);
  const d = await deployOk('iso2', adminToken, page('x'), 'text/html', `?expires=${encodeURIComponent(iso)}`);
  assert.equal(d.site.expires_at, iso.replace('.000Z', 'Z'));
  // CLI: --expires con fecha
  await mkdir(join(workDir, 'isosite'), { recursive: true });
  await writeFile(join(workDir, 'isosite', 'index.html'), page('cli'));
  await cli('publish', join(workDir, 'isosite'), '--slug', 'iso-cli', '--expires', iso);
  assert.equal((await json('/api/sites', { token: adminToken })).sites.find((s: any) => s.slug === 'iso-cli').expires_at, iso.replace('.000Z', 'Z'));
  await assert.rejects(cli('publish', join(workDir, 'isosite'), '--expires', 'tomorrow'), /Invalid expiry value/);
});

test('descarga .zip: contenido actual y versión n (API y mirage pull)', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 255, 254]);
  const v1 = zipSync({ 'index.html': strToU8(page('<p>zip-v1</p>')), 'css/a.css': strToU8('body{color:red}'), 'img/x.png': png });
  await deployOk('dl', adminToken, v1, 'application/zip');
  await deployOk('dl', adminToken, page('<p>zip-v2</p>'));

  const r = await req('/api/sites/dl/download', { token: adminToken });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/zip');
  assert.match(r.headers.get('content-disposition') || '', /attachment; filename="dl\.zip"/);
  const cur = unzipSync(new Uint8Array(await r.arrayBuffer()));
  assert.deepEqual(Object.keys(cur), ['index.html']);
  assert.match(strFromU8(cur['index.html']), /zip-v2/);

  const rv = await req('/api/sites/dl/download?v=1', { token: adminToken });
  assert.equal(rv.status, 200);
  assert.match(rv.headers.get('content-disposition') || '', /filename="dl-v1\.zip"/);
  const old = unzipSync(new Uint8Array(await rv.arrayBuffer()));
  assert.deepEqual(Object.keys(old).sort(), ['css/a.css', 'img/x.png', 'index.html']);
  assert.equal(strFromU8(old['css/a.css']), 'body{color:red}');
  assert.deepEqual(old['img/x.png'], png);

  assert.equal((await req('/api/sites/dl/download?v=99', { token: adminToken })).status, 404);
  assert.equal((await req('/api/sites/dl/download?v=abc', { token: adminToken })).status, 400);
  assert.equal((await req('/api/sites/dl/download')).status, 401);
  // Otro usuario: no existe para él
  const userCookie = await login(USER_EMAIL, USER_PASSWORD);
  assert.equal((await req('/api/sites/dl/download', { cookie: userCookie })).status, 404);
  // Con la cookie del panel (dueño/admin) también funciona
  assert.equal((await req('/api/sites/dl/download', { cookie: adminCookie })).status, 200);

  // Un archivo más grande (varios trozos de deflate) llega íntegro
  const big = strToU8('<p>' + 'lorem ipsum dolor sit amet '.repeat(40_000) + '</p>');
  await deployOk('dl-big', adminToken, zipSync({ 'index.html': big }), 'application/zip');
  const bigZip = unzipSync(new Uint8Array(await (await req('/api/sites/dl-big/download', { token: adminToken })).arrayBuffer()));
  assert.deepEqual(bigZip['index.html'], big);

  // CLI: mirage pull
  const out = join(workDir, 'pulled');
  await cli('pull', 'dl', '-o', out);
  assert.match(await readFile(join(out, 'index.html'), 'utf8'), /zip-v2/);
  const outV = join(workDir, 'pulled-v1');
  await cli('pull', 'dl', '--version', '1', '-o', outV);
  assert.equal(await readFile(join(outV, 'css', 'a.css'), 'utf8'), 'body{color:red}');
  assert.deepEqual(new Uint8Array(await readFile(join(outV, 'img', 'x.png'))), png);
  await assert.rejects(cli('pull', 'dl', '-o', out), /already exists and is not empty/);
  await cli('pull', 'dl', '-o', out, '--force');
  await cli('pull', 'dl-big', '-o', join(workDir, 'pulled-big'));
  assert.deepEqual(new Uint8Array(await readFile(join(workDir, 'pulled-big', 'index.html'))), big);
});

test('cuotas: 413 al pasar la cuota, 403 al pasar el máximo de sitios; uso en /api/me y /api/users', async () => {
  const users = (await json('/api/users', { cookie: adminCookie })).users;
  const u = users.find((x: any) => x.email === USER_EMAIL);
  await json(`/api/users/${u.id}`, { method: 'PATCH', cookie: adminCookie, origin: true, json: { quota_mb: 1, max_sites: 2 } });
  assert.equal((await json(`/api/users/${u.id}`, { method: 'PATCH', cookie: adminCookie, origin: true, json: { quota_mb: -1 } }, 400)).code, 'err.invalidField');
  const userCookie = await login(USER_EMAIL, USER_PASSWORD);
  const userToken = (await json('/api/tokens', { method: 'POST', cookie: userCookie, origin: true, json: { name: 'q' } }, 201)).token;

  const kb600 = page('x'.repeat(600 * 1024));
  await deployOk('q-big', userToken, kb600);
  const over = await deploy('q-big2', userToken, kb600);
  assert.equal(over.status, 413);
  const overBody = await over.json();
  assert.equal(overBody.code, 'err.quotaExceeded');
  assert.match(overBody.error, /of 1\.0 MB/);
  // Re-publicar guarda el contenido actual como versión: también cuenta
  assert.equal((await deploy('q-big', userToken, kb600)).status, 413);
  await deployOk('q-small', userToken, page('small'));
  const max = await deploy('q-third', userToken, page('third'));
  assert.equal(max.status, 403);
  assert.equal((await max.json()).code, 'err.maxSites');

  const me = await json('/api/me', { token: userToken });
  assert.equal(me.usage.sites, 2);
  assert.equal(me.usage.quota_bytes, 1024 * 1024);
  assert.equal(me.usage.max_sites, 2);
  assert.ok(me.usage.bytes > 600 * 1024 && me.usage.bytes < 700 * 1024, `bytes: ${me.usage.bytes}`);

  // La papelera no cuenta: al borrar baja el uso; restaurar vuelve a comprobar el límite
  await json('/api/sites/q-small', { method: 'DELETE', token: userToken });
  assert.equal((await json('/api/me', { token: userToken })).usage.sites, 1);
  await deployOk('q-other', userToken, page('other'));
  const item = (await trashOf(userToken)).find((x) => x.slug === 'q-small');
  assert.equal((await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: userToken }, 403)).code, 'err.maxSites');

  // Admin: uso por usuario y total
  const list = await json('/api/users', { cookie: adminCookie });
  const row = list.users.find((x: any) => x.email === USER_EMAIL);
  assert.equal(row.usage.sites, 2);
  assert.deepEqual(row.usage.limits, { quota_mb: 1, max_sites: 2 });
  assert.ok(list.total.bytes >= row.usage.bytes);
  assert.equal(typeof list.total.sites, 'number');
  // null vuelve al valor de la instancia (ilimitado por defecto)
  await json(`/api/users/${u.id}`, { method: 'PATCH', cookie: adminCookie, origin: true, json: { quota_mb: null, max_sites: null } });
  const me2 = await json('/api/me', { token: userToken });
  assert.equal(me2.usage.quota_bytes, null);
  assert.equal(me2.usage.max_sites, null);
  await deployOk('q-third', userToken, page('third'));
});

test('borrar un usuario: sus sitios van a la papelera del admin y se pueden restaurar', async () => {
  const users = (await json('/api/users', { cookie: adminCookie })).users;
  const u = users.find((x: any) => x.email === USER_EMAIL);
  await json(`/api/users/${u.id}`, { method: 'DELETE', cookie: adminCookie, origin: true });
  assert.equal((await req('/s/q-big/')).status, 404);
  const tr = await trashOf(adminToken);
  const mine = tr.filter((x) => ['q-big', 'q-other', 'q-third', 'q-small'].includes(x.slug));
  assert.equal(mine.length, 4, JSON.stringify(tr.map((x) => x.slug)));
  const admin = (await json('/api/me', { token: adminToken })).user;
  assert.ok(mine.every((x) => x.owner_id === admin.id));
  const big = mine.find((x) => x.slug === 'q-big');
  assert.equal(big.deleted_reason, 'admin');
  await json(`/api/trash/${big.id}/restore`, { method: 'POST', token: adminToken });
  assert.equal((await req('/s/q-big/')).status, 200);
});

test('barridos al arrancar: expirado → papelera; papelera vieja → purga; carpeta huérfana → papelera', async () => {
  await deployOk('exp1', adminToken, page('<p>caduca</p>'), 'text/html', '?expires=1h');
  await deployOk('old1', adminToken);
  await json('/api/sites/old1', { method: 'DELETE', token: adminToken });
  const oldItem = (await trashOf(adminToken)).find((x) => x.slug === 'old1');
  sqlite((d) => {
    d.prepare('UPDATE sites SET expires_at = ? WHERE slug = ?').run('2000-01-01T00:00:00Z', 'exp1');
    d.prepare('UPDATE sites SET deleted_at = ? WHERE id = ?').run('2000-01-01T00:00:00Z', oldItem.id);
  });
  await mkdir(join(dataDir, 'sites', 'huerfana'), { recursive: true });
  await writeFile(join(dataDir, 'sites', 'huerfana', 'index.html'), 'perdida');

  await stopServer();
  await startServer();

  const tr = await trashOf(adminToken);
  const exp = tr.find((x) => x.slug === 'exp1');
  assert.ok(exp, 'exp1 debería estar en la papelera');
  assert.equal(exp.deleted_reason, 'expired');
  assert.ok(!tr.some((x) => x.id === oldItem.id), 'old1 debería haberse purgado');
  assert.ok(!(await exists(join(dataDir, 'trash', String(oldItem.id)))));
  // La carpeta huérfana se movió (no se borró)
  assert.ok(!(await exists(join(dataDir, 'sites', 'huerfana'))));
  const orphans = await readdir(join(dataDir, 'trash', 'orphans'));
  const o = orphans.find((n) => n.startsWith('huerfana-'));
  assert.ok(o, `orphans: ${orphans}`);
  assert.equal(await readFile(join(dataDir, 'trash', 'orphans', o, 'current', 'index.html'), 'utf8'), 'perdida');
  // Restaurar un expirado: la nueva expiración es la por defecto (never) salvo que se indique
  const r = await json(`/api/trash/${exp.id}/restore`, { method: 'POST', token: adminToken });
  assert.equal(r.site.expires_at, null);
  assert.equal((await req('/s/exp1/')).status, 200);
});

test('renombrar: 301 desde el slug anterior (con ruta), reservado para otros, liberable', async () => {
  await deployOk('old-name', adminToken, page('renombrado'));
  const r = await json('/api/sites/old-name', { method: 'PATCH', token: adminToken, json: { slug: 'new-name' } });
  assert.equal(r.site.slug, 'new-name');
  assert.deepEqual(r.site.redirects, ['old-name']);
  assert.match(await (await req('/s/new-name/')).text(), /renombrado/);
  const red = await req('/s/old-name/sub/page.html?x=1');
  assert.equal(red.status, 301);
  assert.equal(red.headers.get('location'), '/s/new-name/sub/page.html?x=1');
  // Versiones siguen disponibles tras renombrar
  await deployOk('new-name', adminToken, page('v2'));
  assert.equal((await json('/api/sites/new-name/versions', { token: adminToken })).versions.length, 1);
  // Otro usuario no puede tomar el slug anterior
  await json('/api/users', { method: 'POST', cookie: adminCookie, origin: true, json: { email: 'renamer@feat.local', password: USER_PASSWORD } }, 201);
  const userCookie = await login('renamer@feat.local', USER_PASSWORD);
  const ut = (await json('/api/tokens', { method: 'POST', cookie: userCookie, origin: true, json: { name: 'rn' } }, 201)).token;
  const taken = await deploy('old-name', ut);
  assert.equal(taken.status, 409);
  assert.equal((await taken.json()).code, 'err.slugReserved');
  // Slug ocupado / inválido
  await deployOk('busy-name', adminToken);
  assert.equal((await req('/api/sites/new-name', { method: 'PATCH', token: adminToken, json: { slug: 'busy-name' } })).status, 409);
  assert.equal((await req('/api/sites/new-name', { method: 'PATCH', token: adminToken, json: { slug: 'Bad Slug' } })).status, 400);
  // Liberar
  const rel = await json('/api/sites/new-name/redirects/old-name', { method: 'DELETE', token: adminToken });
  assert.deepEqual(rel.site.redirects, []);
  assert.equal((await req('/s/old-name/')).status, 404);
});

test('transferir: solo admin; cambia el dueño y el sandbox efectivo', async () => {
  const u = (await json('/api/users', { method: 'POST', cookie: adminCookie, origin: true, json: { email: 'heir@feat.local', password: USER_PASSWORD } }, 201)).user;
  await deployOk('gift', adminToken);
  await json('/api/sites/gift', { method: 'PATCH', cookie: adminCookie, origin: true, json: { sandbox: false } });
  assert.equal((await req('/s/gift/')).headers.get('content-security-policy'), null);
  const r = await json('/api/sites/gift', { method: 'PATCH', cookie: adminCookie, origin: true, json: { owner_id: u.id } });
  assert.equal(r.site.owner_id, u.id);
  assert.equal(r.site.sandbox, true, 'un sitio de un usuario normal siempre va con sandbox');
  assert.match((await req('/s/gift/')).headers.get('content-security-policy') || '', /^sandbox /);
  const userCookie = await login('heir@feat.local', USER_PASSWORD);
  const sites = (await json('/api/sites', { cookie: userCookie })).sites;
  assert.ok(sites.some((s: any) => s.slug === 'gift'));
  // Un usuario normal no puede transferir
  const deny = await req('/api/sites/gift', { method: 'PATCH', cookie: userCookie, origin: true, json: { owner_id: 1 } });
  assert.equal(deny.status, 403);
});
