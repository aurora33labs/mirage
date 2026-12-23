// Pruebas de humo: arrancan el servidor real en un puerto libre con un DATA_DIR temporal
// y lo ejercitan por HTTP, MCP remoto, CLI y MCP stdio. Ejecutar con `npm test`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { zipSync, strToU8 } from 'fflate';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'cli', 'mirage.mjs');
const ADMIN_EMAIL = 'admin@test.local';
const ADMIN_PASSWORD = 'admin-pass-123';
const USER_EMAIL = 'user@test.local';
const USER_PASSWORD = 'user-pass-123';

let server: ChildProcess | undefined;
let serverLog = '';
let dataDir = '';
let homeDir = '';
let BASE = '';
let adminToken = '';
let userToken = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const run = promisify(execFile);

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
  const headers: Record<string, string> = { ...(o.headers || {}) };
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

async function deploy(slug: string, body: BodyInit, contentType: string, query = '', token = adminToken, expect?: number): Promise<any> {
  const r = await req(`/api/sites/${slug}/deploy${query}`, { method: 'POST', token, body, headers: { 'Content-Type': contentType } });
  const text = await r.text();
  if (expect !== undefined) assert.equal(r.status, expect, `deploy ${slug} → ${r.status}: ${text.slice(0, 300)}`);
  else assert.ok(r.status === 200 || r.status === 201, `deploy ${slug} → ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function login(email: string, password: string): Promise<string> {
  const r = await req('/login', {
    method: 'POST',
    origin: true,
    body: new URLSearchParams({ email, password, next: '/' }),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(r.status, 303, `login ${email} → ${r.status}`);
  const sc = r.headers.get('set-cookie') || '';
  const m = /sid=([^;]+)/.exec(sc);
  assert.ok(m, `sin cookie sid: ${sc}`);
  return `sid=${m[1]}`;
}

async function getSite(slug: string): Promise<any> {
  const { sites } = await json('/api/sites', { token: adminToken });
  return sites.find((s: any) => s.slug === slug);
}

const HEALTH_TOKEN = 'health-token-0123456789';
const page = (body: string, title = 'Test') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-test-data-'));
  homeDir = await mkdtemp(join(tmpdir(), 'mirage-test-home-'));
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
    AURORA_HEALTH_TOKEN: HEALTH_TOKEN,
    NODE_NO_WARNINGS: '1',
  };
  delete env.RAILWAY_PUBLIC_DOMAIN;
  delete env.NODE_TEST_CONTEXT; // que el servidor no se crea un subproceso de node:test
  server = spawn(process.execPath, ['src/server.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.on('data', (d) => (serverLog += d));
  server.stderr!.on('data', (d) => (serverLog += d));
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`El servidor terminó (code ${server.exitCode}):\n${serverLog}`);
    try {
      const r = await fetch(`${BASE}/healthz`);
      if (r.ok) break;
      // Backend sin /healthz todavía: aceptar /login como señal de vida (la prueba de healthz fallará aparte)
      if ((await fetch(`${BASE}/login`)).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`El servidor no arrancó a tiempo:\n${serverLog}`);
    await sleep(150);
  }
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
  await rm(homeDir, { recursive: true, force: true });
});

// ───────────────────────── base ─────────────────────────

test('healthz responde ok con versión', async () => {
  const j = await json('/healthz');
  assert.equal(j.ok, true);
  assert.equal(typeof j.version, 'string');
});

test('aurora health: sin token o con uno incorrecto solo el estado; con el token, el detalle', async () => {
  for (const token of [undefined, 'otro-token', adminToken || 'x']) {
    const r = await req('/api/aurora/health', { token });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { status: 'ok' });
  }
  const r = await req('/api/aurora/health', { token: HEALTH_TOKEN });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.status, 'ok');
  assert.deepEqual(j.checks.map((c: any) => c.key), ['db', 'storage', 'email', 'cron']);
  for (const c of j.checks) {
    assert.ok(/^[a-z]+$/.test(c.key) && c.label && ['ok', 'degraded', 'down'].includes(c.status), JSON.stringify(c));
    assert.ok(!c.detail || c.detail.length <= 120, c.detail);
  }
  assert.equal(typeof j.checks[0].latencyMs, 'number');
  assert.ok(!Number.isNaN(Date.parse(j.version.deployedAt)));
});

test('login: exige Origin, rechaza credenciales malas y crea sesión', async () => {
  const form = new URLSearchParams({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  const ct = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const noOrigin = await req('/login', { method: 'POST', body: form, headers: ct });
  assert.equal(noOrigin.status, 403);
  const bad = await req('/login', { method: 'POST', origin: true, body: new URLSearchParams({ email: ADMIN_EMAIL, password: 'nope' }), headers: ct });
  assert.equal(bad.status, 401);
  const cookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  const me = await json('/api/me', { cookie });
  assert.equal(me.user.email, ADMIN_EMAIL);
  assert.equal(me.user.role, 'admin');
  // CSRF: método no-GET con cookie y sin Origin → 403
  const csrf = await req('/api/tokens', { method: 'POST', cookie, json: { name: 'x' } });
  assert.equal(csrf.status, 403);
  // Token de API
  const t = await json('/api/tokens', { method: 'POST', cookie, origin: true, json: { name: 'smoke' } }, 201);
  assert.match(t.token, /^pd_/);
  adminToken = t.token;
  const me2 = await json('/api/me', { token: adminToken });
  assert.equal(me2.user.email, ADMIN_EMAIL);
  const badTok = await req('/api/me', { token: 'pd_invalido' });
  assert.equal(badTok.status, 401);
});

test('deploy html + cabecera CSP sandbox', async () => {
  const r = await deploy('hello', page('<h1>Hola mundo</h1>', 'Hola'), 'text/html');
  assert.equal(r.site.slug, 'hello');
  assert.equal(r.url, `${BASE}/s/hello/`);
  const res = await req('/s/hello/');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Hola mundo/);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /\bsandbox\b/);
  assert.doesNotMatch(csp, /allow-same-origin/);
  const redir = await req('/s/hello');
  assert.equal(redir.status, 301);
});

test('deploy zip con subcarpetas, CSS absoluto y redirección por Referer', async () => {
  const zip = zipSync({
    'index.html': strToU8(page('<link rel="stylesheet" href="/css/site.css"><a href="sub/page.html">x</a>')),
    'css/site.css': strToU8('body{color:rebeccapurple}'),
    'sub/page.html': strToU8(page('<p>subpágina</p>')),
  });
  const r = await deploy('folder', zip, 'application/zip', '?title=Carpeta');
  assert.equal(r.site.title, 'Carpeta');
  assert.equal(r.site.files, 3);
  const css = await req('/s/folder/css/site.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') || '', /text\/css/);
  assert.match(await css.text(), /rebeccapurple/);
  const sub = await req('/s/folder/sub/page.html');
  assert.equal(sub.status, 200);
  assert.match(await sub.text(), /subpágina/);
  const abs = await req('/css/site.css', { headers: { Referer: `${BASE}/s/folder/` } });
  assert.equal(abs.status, 302);
  assert.equal(abs.headers.get('location'), '/s/folder/css/site.css');
  const files = await json('/api/sites/folder/files', { token: adminToken });
  assert.deepEqual(files.files.map((f: any) => f.path).sort(), ['css/site.css', 'index.html', 'sub/page.html']);
});

test('sitio con contraseña: 401 sin cookie, 200 tras autenticarse', async () => {
  await deploy('secret', page('<p>contenido privado</p>'), 'text/html');
  const s = await json('/api/sites/secret', { method: 'PATCH', token: adminToken, json: { visibility: 'password', password: 'abrete-sesamo' } });
  assert.equal(s.site.visibility, 'password');
  const locked = await req('/s/secret/');
  assert.equal(locked.status, 401);
  assert.doesNotMatch(await locked.text(), /contenido privado/);
  const wrong = await req('/s/secret/__auth', { method: 'POST', body: new URLSearchParams({ password: 'mal' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.notEqual(wrong.status, 303);
  const ok = await req('/s/secret/__auth', { method: 'POST', body: new URLSearchParams({ password: 'abrete-sesamo' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.ok([302, 303].includes(ok.status), `auth → ${ok.status}`);
  const cookie = (ok.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie, 'sin cookie del sitio');
  const open = await req('/s/secret/', { cookie });
  assert.equal(open.status, 200);
  assert.match(await open.text(), /contenido privado/);
});

test('usuario normal: no puede publicar en un slug ajeno (409) ni ver sitios ajenos', async () => {
  // Gestionar usuarios requiere sesión: ni el token del admin puede hacerlo
  const viaToken = await req('/api/users', { method: 'POST', token: adminToken, json: { email: USER_EMAIL, password: USER_PASSWORD } });
  assert.equal(viaToken.status, 403);
  assert.equal((await viaToken.json()).code, 'err.sessionRequired');
  const adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  await json('/api/users', { method: 'POST', cookie: adminCookie, origin: true, json: { email: USER_EMAIL, name: 'User', password: USER_PASSWORD, role: 'user' } }, 201);
  const cookie = await login(USER_EMAIL, USER_PASSWORD);
  userToken = (await json('/api/tokens', { method: 'POST', cookie, origin: true, json: { name: 'u' } }, 201)).token;
  const r = await req('/api/sites/hello/deploy', { method: 'POST', token: userToken, body: page('pwned'), headers: { 'Content-Type': 'text/html' } });
  assert.equal(r.status, 409);
  const { sites } = await json('/api/sites', { token: userToken });
  assert.equal(sites.length, 0);
  const del = await req('/api/sites/hello', { method: 'DELETE', token: userToken });
  assert.notEqual(del.status, 200);
  const users = await req('/api/users', { token: userToken });
  assert.equal(users.status, 403);
  // El contenido del admin sigue intacto
  assert.match(await (await req('/s/hello/')).text(), /Hola mundo/);
});

// ───────────────────────── MCP remoto ─────────────────────────

async function mcp(path: string, msg: unknown, token?: string): Promise<any> {
  const r = await req(path, { method: 'POST', token, json: msg, headers: { Accept: 'application/json, text/event-stream' } });
  const text = await r.text();
  assert.equal(r.status, 200, `${path} → ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

test('MCP remoto: initialize, tools/list, publish_html (header y token en ruta)', async () => {
  const unauth = await req('/mcp', { method: 'POST', json: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} } });
  assert.equal(unauth.status, 401);
  const init = await mcp('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }, adminToken);
  assert.equal(init.result.serverInfo.name, 'mirage');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const notif = await req('/mcp', { method: 'POST', token: adminToken, json: { jsonrpc: '2.0', method: 'notifications/initialized' } });
  assert.equal(notif.status, 202);
  const list = await mcp(`/mcp/${adminToken}`, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = list.result.tools.map((t: any) => t.name);
  for (const n of ['publish_html', 'publish_files', 'list_sites', 'list_files', 'update_site', 'delete_site']) assert.ok(names.includes(n), `falta ${n}`);
  const call = await mcp('/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'publish_html', arguments: { html: page('<p>desde mcp</p>'), slug: 'mcp-page' } } }, adminToken);
  assert.ok(!call.result.isError, call.result.content?.[0]?.text);
  assert.match(call.result.content[0].text, /\/s\/mcp-page\//);
  assert.match(await (await req('/s/mcp-page/')).text(), /desde mcp/);
  const getMcp = await req('/mcp', { token: adminToken });
  assert.equal(getMcp.status, 405);
});

// ───────────────────────── CLI ─────────────────────────

function cliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: homeDir, MIRAGE_URL: BASE, MIRAGE_TOKEN: adminToken, MIRAGE_LANG: 'es', NODE_NO_WARNINGS: '1' };
  delete env.DOCS_URL;
  delete env.DOCS_TOKEN;
  delete env.NODE_TEST_CONTEXT;
  return env;
}
const cli = (...args: string[]) => run(process.execPath, [CLI, ...args], { env: cliEnv(), cwd: homeDir, timeout: 20_000 });

test('CLI: publish carpeta, valida --expires, list, rm, --version', async () => {
  const dir = join(homeDir, 'mi-proyecto');
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'index.html'), page('<p>desde la cli</p>'));
  await writeFile(join(dir, 'assets', 'app.js'), 'console.log(1)');
  const pub = await cli('publish', dir, '--title', 'Desde CLI');
  assert.equal(pub.stdout.trim(), `${BASE}/s/mi-proyecto/`);
  assert.match(await (await req('/s/mi-proyecto/')).text(), /desde la cli/);
  assert.equal((await req('/s/mi-proyecto/assets/app.js')).status, 200);

  await assert.rejects(cli('publish', dir, '--expires', '2w'), /expiración inválido/);

  const ls = await cli('list');
  assert.match(ls.stdout, /mi-proyecto/);
  assert.match(ls.stdout, /EXPIRA/);
  assert.match(ls.stdout, /VISTAS/);
  const lsj = JSON.parse((await cli('list', '--json')).stdout);
  assert.ok(lsj.some((s: any) => s.slug === 'mi-proyecto' && s.title === 'Desde CLI'));

  await cli('rm', 'mi-proyecto', '-y');
  assert.equal((await req('/s/mi-proyecto/')).status, 404);
  assert.equal((await cli('--version')).stdout.trim(), '1.0.0');
});

test('CLI: mcp stdio expone las herramientas v1', async () => {
  const child = spawn(process.execPath, [CLI, 'mcp'], { env: cliEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  child.stdin.end();
  await new Promise((r) => child.once('exit', r));
  const msgs = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(msgs.find((m) => m.id === 1).result.serverInfo.name, 'mirage');
  const tools = msgs.find((m) => m.id === 2).result.tools;
  const names = tools.map((t: any) => t.name);
  for (const n of ['publish_path', 'publish_html', 'publish_markdown', 'list_sites', 'update_site', 'delete_site', 'list_versions', 'rollback_site'])
    assert.ok(names.includes(n), `falta ${n}`);
  for (const n of ['publish_path', 'publish_html', 'publish_markdown'])
    assert.ok(tools.find((t: any) => t.name === n).inputSchema.properties.expires, `${n} sin expires`);
});

// ───────────────────────── v1 ─────────────────────────

test('v1 markdown: .md suelto se renderiza y ?raw devuelve el original', async () => {
  const md = '# Notas de prueba\n\nTexto con **negrita**.\n\n```js\nconst x = 1;\n```\n';
  const r = await deploy('notes', md, 'text/markdown; charset=utf-8', '?filename=notes.md');
  assert.equal(r.site.slug, 'notes');
  const html = await req('/s/notes/', { headers: { Accept: 'text/html' } });
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type') || '', /text\/html/);
  const body = await html.text();
  assert.match(body, /<h1[^>]*>.*Notas de prueba/);
  assert.match(body, /<strong>negrita<\/strong>/);
  const raw = await req('/s/notes/index.md?raw');
  assert.equal(raw.status, 200);
  assert.match(raw.headers.get('content-type') || '', /text\/plain/);
  assert.equal(await raw.text(), md);
  // Carpeta sin index.html pero con README.md → portada renderizada
  const zip = zipSync({ 'README.md': strToU8('# Léeme\n\nhola'), 'img/a.txt': strToU8('a') });
  await deploy('readme-site', zip, 'application/zip');
  const readme = await req('/s/readme-site/');
  assert.equal(readme.status, 200);
  assert.match(await readme.text(), /<h1[^>]*>.*Léeme/);
});

test('v1 markdown: CLI publica .md y MCP remoto publish_markdown', async () => {
  const file = join(homeDir, 'informe.md');
  await writeFile(file, '# Informe\n\nDesde la CLI.\n');
  const pub = await cli('publish', file);
  assert.equal(pub.stdout.trim(), `${BASE}/s/informe/`);
  assert.match(await (await req('/s/informe/')).text(), /<h1[^>]*>.*Informe/);
  const list = await mcp('/mcp', { jsonrpc: '2.0', id: 8, method: 'tools/list' }, adminToken);
  const names = list.result.tools.map((t: any) => t.name);
  for (const n of ['publish_markdown', 'list_versions', 'rollback_site']) assert.ok(names.includes(n), `falta ${n} (MCP remoto)`);
  const call = await mcp('/mcp', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'publish_markdown', arguments: { markdown: '# Desde MCP\n\nok', slug: 'mcp-md' } } }, adminToken);
  assert.ok(!call.result.isError, call.result.content?.[0]?.text);
  assert.match(await (await req('/s/mcp-md/')).text(), /Desde MCP/);
});

test('v1 expiración: expires=1h fija expires_at; caducado → 410', async () => {
  const r = await deploy('temp', page('<p>efímero</p>'), 'text/html', '?expires=1h');
  assert.ok(r.site.expires_at, 'expires_at debería tener valor');
  const dt = Date.parse(r.site.expires_at) - Date.now();
  assert.ok(dt > 50 * 60_000 && dt <= 61 * 60_000, `expires_at fuera de rango: ${r.site.expires_at}`);
  const bad = await req('/api/sites/temp/deploy?expires=2w', { method: 'POST', token: adminToken, body: page('x'), headers: { 'Content-Type': 'text/html' } });
  assert.equal(bad.status, 400);
  // Re-publicar sin expires conserva la caducidad
  const again = await deploy('temp', page('<p>efímero 2</p>'), 'text/html');
  assert.equal(again.site.expires_at, r.site.expires_at);
  // Sin expires (por defecto never) → null
  const perm = await deploy('perm', page('<p>permanente</p>'), 'text/html');
  assert.equal(perm.site.expires_at, null);
  // PATCH expires
  const patched = await json('/api/sites/perm', { method: 'PATCH', token: adminToken, json: { expires: '1d' } });
  assert.ok(patched.site.expires_at);
  // Forzar caducidad en la DB (no hay API para ello)
  const sdb = new DatabaseSync(join(dataDir, 'db.sqlite'));
  try {
    sdb.exec('PRAGMA busy_timeout = 5000;');
    sdb.prepare('UPDATE sites SET expires_at = ? WHERE slug = ?').run('2000-01-01T00:00:00Z', 'temp');
  } finally {
    sdb.close();
  }
  const gone = await req('/s/temp/');
  assert.equal(gone.status, 410);
  assert.doesNotMatch(await gone.text(), /efímero/);
});

test('v1 versiones: re-publicar guarda versiones y rollback las restaura', async () => {
  for (const v of ['uno', 'dos', 'tres']) await deploy('versioned', page(`<p>version-${v}</p>`), 'text/html');
  const { versions } = await json('/api/sites/versioned/versions', { token: adminToken });
  assert.ok(versions.length >= 2, `versiones: ${JSON.stringify(versions)}`);
  assert.ok(versions[0].n > versions[1].n, 'deben venir de la más reciente a la más antigua');
  for (const v of versions) {
    assert.equal(typeof v.size, 'number');
    assert.equal(typeof v.files, 'number');
    assert.ok(v.created_at);
  }
  assert.equal((await getSite('versioned')).versions, versions.length);
  // La más reciente es "dos"
  const rb = await json(`/api/sites/versioned/rollback/${versions[0].n}`, { method: 'POST', token: adminToken });
  assert.equal(rb.site.slug, 'versioned');
  assert.match(await (await req('/s/versioned/')).text(), /version-dos/);
  // "tres" quedó guardada como versión; la CLI la lista y la restaura
  const vs = await cli('versions', 'versioned');
  assert.match(vs.stdout, /FECHA/);
  const { versions: after } = await json('/api/sites/versioned/versions', { token: adminToken });
  await cli('rollback', 'versioned', String(after[0].n), '-y');
  assert.match(await (await req('/s/versioned/')).text(), /version-tres/);
  const missing = await req('/api/sites/versioned/rollback/9999', { method: 'POST', token: adminToken });
  assert.equal(missing.status, 404);
  const foreign = await req(`/api/sites/versioned/versions`, { token: userToken });
  assert.notEqual(foreign.status, 200);
});

test('v1 vistas: solo las navegaciones a documentos cuentan', async () => {
  await deploy('counted', zipSync({ 'index.html': strToU8(page('<p>cuenta</p>')), 'a.css': strToU8('a{}') }), 'application/zip');
  const before = (await getSite('counted')).views;
  assert.equal(before, 0);
  for (let i = 0; i < 2; i++) {
    const r = await req('/s/counted/', { headers: { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' } });
    assert.equal(r.status, 200);
    await r.arrayBuffer();
  }
  const sub = await req('/s/counted/a.css', { headers: { 'Sec-Fetch-Dest': 'style' } });
  await sub.arrayBuffer();
  let s = await getSite('counted');
  for (let i = 0; i < 10 && s.views < 2; i++) {
    await sleep(100);
    s = await getSite('counted');
  }
  assert.equal(s.views, 2);
  assert.ok(s.last_view_at);
});
