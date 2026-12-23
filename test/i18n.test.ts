// Pruebas de internacionalización (es/en): diccionarios, negociación de idioma, errores de la API,
// preferencia del usuario (PATCH /api/me), MCP remoto y CLI. Arrancan su propio servidor.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { keysOf, negotiate, t, tp, LOCALES } from '../src/i18n/index.ts';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'cli', 'mirage.mjs');
const ADMIN_EMAIL = 'admin@i18n.test';
const ADMIN_PASSWORD = 'admin-pass-123';

let server: ChildProcess | undefined;
let serverLog = '';
let dataDir = '';
let homeDir = '';
let BASE = '';
let token = '';
let cookie = '';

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

function req(path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<Response> {
  return fetch(BASE + path, { redirect: 'manual', ...init });
}

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-i18n-data-'));
  homeDir = await mkdtemp(join(tmpdir(), 'mirage-i18n-home-'));
  const port = await freePort();
  BASE = `http://localhost:${port}`;
  const env: Record<string, string | undefined> = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: dataDir,
    PUBLIC_URL: BASE,
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    DEFAULT_LOCALE: 'es',
    SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
    NODE_NO_WARNINGS: '1',
  };
  delete env.RAILWAY_PUBLIC_DOMAIN;
  delete env.NODE_TEST_CONTEXT;
  server = spawn(process.execPath, ['src/server.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.on('data', (d) => (serverLog += d));
  server.stderr!.on('data', (d) => (serverLog += d));
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`El servidor terminó (code ${server.exitCode}):\n${serverLog}`);
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`El servidor no arrancó a tiempo:\n${serverLog}`);
    await sleep(150);
  }
  // Sesión de panel + token de API
  const r = await req('/login', {
    method: 'POST',
    headers: { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD, next: '/' }),
  });
  assert.equal(r.status, 303);
  cookie = `sid=${/sid=([^;]+)/.exec(r.headers.get('set-cookie') || '')![1]}`;
  const tk = await req('/api/tokens', {
    method: 'POST',
    headers: { Cookie: cookie, Origin: BASE, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'i18n' }),
  });
  token = (await tk.json()).token;
  assert.ok(token);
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

// ───────────────────────── diccionarios ─────────────────────────

test('i18n: todos los idiomas tienen exactamente las mismas claves (ui + server)', () => {
  const ref = keysOf('en');
  assert.ok(ref.length > 0);
  for (const l of LOCALES) {
    const keys = keysOf(l);
    const missing = ref.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !ref.includes(k));
    assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, `claves distintas en ${l}`);
  }
});

test('i18n: la CLI tiene las mismas claves en es y en', async () => {
  const src = await readFile(CLI, 'utf8');
  const start = src.indexOf('const MESSAGES = ');
  const end = src.indexOf('function detectLang');
  assert.ok(start > 0 && end > start, 'no se encontró MESSAGES en la CLI');
  const M = new Function(`return ${src.slice(start + 'const MESSAGES = '.length, end).trim().replace(/;$/, '')}`)();
  assert.deepEqual(Object.keys(M.es).sort(), Object.keys(M.en).sort());
});

test('i18n: negotiate, t y tp', () => {
  assert.equal(negotiate('en-US,en;q=0.9'), 'en');
  assert.equal(negotiate('fr'), null);
  assert.equal(negotiate('fr,es;q=0.5'), 'es');
  assert.equal(negotiate('es-MX,en;q=0.8'), 'es');
  assert.equal(negotiate(''), null);
  assert.equal(t('en', 'err.passwordTooShort', { min: 6 }), 'Password must be at least 6 characters');
  assert.equal(t('es', 'err.passwordTooShort', { min: 6 }), 'La contraseña debe tener al menos 6 caracteres');
  assert.equal(t('es', 'no.such.key'), 'no.such.key');
  assert.equal(tp('en', 'mcp.res.files', 1), '1 file');
  assert.equal(tp('en', 'mcp.res.files', 3), '3 files');
  assert.equal(tp('es', 'mcp.res.versions', 1), '1 versión');
});

// ───────────────────────── API ─────────────────────────

test('API: errores con token siguen Accept-Language y llevan code', async () => {
  for (const [lang, expected] of [
    ['en', 'Site not found'],
    ['es', 'Sitio no encontrado'],
  ]) {
    const r = await req('/api/sites/no-existe', { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'Accept-Language': lang } });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: expected, code: 'err.siteNotFound' });
  }
  // Con parámetros
  const r = await req('/api/sites/x/deploy?expires=2w', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'en-US,en;q=0.9', 'Content-Type': 'text/html' },
    body: '<p>hi</p>',
  });
  assert.equal(r.status, 400);
  const b = await r.json();
  assert.equal(b.code, 'err.invalidExpires');
  assert.match(b.error, /^Invalid expires: use never, 1h/);
  // Token inválido (sin usuario): Accept-Language decide
  const bad = await req('/api/me', { headers: { Authorization: 'Bearer nope', 'Accept-Language': 'en' } });
  assert.equal(bad.status, 401);
  assert.deepEqual(await bad.json(), { error: 'Invalid token', code: 'err.invalidToken' });
});

test('Páginas públicas /s/*: 404, contraseña y 410 siguen cookie lang > Accept-Language', async () => {
  // 404
  for (const [lang, text] of [['en', 'Page not found'], ['es', 'Página no encontrada']]) {
    const r = await req('/s/no-existe-i18n/', { headers: { 'Accept-Language': lang } });
    assert.equal(r.status, 404);
    assert.equal(r.headers.get('content-language'), lang);
    const html = await r.text();
    assert.ok(html.includes(`<html lang="${lang}"`) && html.includes(text), `404 ${lang}`);
  }
  // Contraseña
  const dep = await req('/api/sites/i18n-priv/deploy', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/html' },
    body: '<p>secreto</p>',
  });
  assert.ok(dep.ok, `deploy ${dep.status}`);
  const pat = await req('/api/sites/i18n-priv', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ visibility: 'password', password: 'pw-1234' }),
  });
  assert.ok(pat.ok, `patch ${pat.status}`);
  const en = await (await req('/s/i18n-priv/', { headers: { 'Accept-Language': 'en', Accept: 'text/html' } })).text();
  assert.ok(en.includes('Protected content') && en.includes('View content'), 'password en');
  // La cookie lang gana sobre el navegador
  const es = await (await req('/s/i18n-priv/', { headers: { 'Accept-Language': 'en', Cookie: 'lang=es', Accept: 'text/html' } })).text();
  assert.ok(es.includes('Contenido protegido'), 'password es por cookie');
  const wrong = await req('/s/i18n-priv/__auth', {
    method: 'POST',
    headers: { 'Accept-Language': 'en', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'password=nope',
  });
  assert.ok((await wrong.text()).includes('Incorrect password'), 'password wrong en');
  // Limpieza: otras pruebas esperan que este usuario no tenga sitios
  const del = await req('/api/sites/i18n-priv', { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  assert.ok(del.ok, `delete ${del.status}`);
});

test('API: PATCH /api/me fija el idioma del usuario por encima del navegador', async () => {
  const h = { Cookie: cookie, Origin: BASE, 'Content-Type': 'application/json' };
  const set = await req('/api/me', { method: 'PATCH', headers: h, body: JSON.stringify({ locale: 'en' }) });
  assert.equal(set.status, 200);
  assert.equal((await set.json()).user.locale, 'en');
  assert.match(set.headers.get('set-cookie') || '', /lang=en/);

  const page = await req('/', { headers: { Cookie: cookie, 'Accept-Language': 'es' } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html lang="en"/);

  // Con sesión, el perfil gana sobre Accept-Language también en los errores de la API
  const e = await req('/api/sites/no-existe', { method: 'DELETE', headers: { ...h, 'Accept-Language': 'es' } });
  assert.equal((await e.json()).error, 'Site not found');

  const bad = await req('/api/me', { method: 'PATCH', headers: h, body: JSON.stringify({ locale: 'fr' }) });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'err.invalidLocale');

  const reset = await req('/api/me', { method: 'PATCH', headers: h, body: JSON.stringify({ locale: null }) });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).user.locale, null);
  const auto = await req('/', { headers: { Cookie: cookie, 'Accept-Language': 'es' } });
  assert.match(await auto.text(), /<html lang="es"/);
});

// ───────────────────────── MCP remoto ─────────────────────────

async function mcp(body: unknown, lang: string): Promise<any> {
  const r = await req('/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Accept-Language': lang, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(r.status, 200);
  return r.json();
}

test('MCP remoto: tools/list y resultados en el idioma de Accept-Language', async () => {
  const en = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'en');
  const es = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'es');
  const desc = (r: any, name: string) => r.result.tools.find((x: any) => x.name === name).description;
  assert.match(desc(en, 'delete_site'), /Deletes a published site/);
  assert.match(desc(es, 'delete_site'), /Borra un sitio publicado/);
  // Mismos nombres y esquemas (salvo descripciones)
  const strip = (r: any) => JSON.stringify(r.result.tools, (k, v) => (k === 'description' ? undefined : v));
  assert.equal(strip(en), strip(es));

  const call = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete_site', arguments: { slug: 'nope' } } }, 'en');
  assert.equal(call.result.isError, true);
  assert.equal(call.result.content[0].text, 'Error: Site not found');
  const unknown = await mcp({ jsonrpc: '2.0', id: 3, method: 'foo/bar' }, 'es');
  assert.equal(unknown.error.message, 'Método no soportado: foo/bar');
});

// ───────────────────────── CLI ─────────────────────────

function cliEnv(lang: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: homeDir, MIRAGE_URL: BASE, MIRAGE_TOKEN: token, NODE_NO_WARNINGS: '1' };
  for (const k of ['MIRAGE_LANG', 'LC_ALL', 'LC_MESSAGES', 'LANG', 'DOCS_URL', 'DOCS_TOKEN', 'NODE_TEST_CONTEXT']) delete env[k];
  return { ...env, ...lang };
}
const cli = (lang: Record<string, string>, ...args: string[]) => run(process.execPath, [CLI, ...args], { env: cliEnv(lang), cwd: homeDir, timeout: 20_000 });

test('CLI: ayuda y errores según MIRAGE_LANG / LC_* / LANG', async () => {
  assert.match((await cli({ LANG: 'en_US.UTF-8' }, '--help')).stdout, /^Usage:/m);
  assert.match((await cli({ LANG: 'es_MX.UTF-8' }, 'help')).stdout, /^Uso:/m);
  assert.match((await cli({ LANG: 'C' }, 'help')).stdout, /^Usage:/m);
  // Prioridad: MIRAGE_LANG > LC_ALL > LC_MESSAGES > LANG
  assert.match((await cli({ LANG: 'en_US.UTF-8', LC_ALL: 'es_ES.UTF-8' }, 'help')).stdout, /^Uso:/m);
  assert.match((await cli({ LC_ALL: 'es_ES.UTF-8', MIRAGE_LANG: 'en' }, 'help')).stdout, /^Usage:/m);

  // Error local
  await assert.rejects(cli({ MIRAGE_LANG: 'en' }, 'publish', '.', '--expires', '2w'), /Invalid expiry value/);
  await assert.rejects(cli({ MIRAGE_LANG: 'es' }, 'publish', '.', '--expires', '2w'), /expiración inválido/);
  // Error del servidor: la CLI envía Accept-Language
  await assert.rejects(cli({ MIRAGE_LANG: 'en' }, 'rollback', 'no-existe', '1', '-y'), /Error 404: Site not found/);
  await assert.rejects(cli({ MIRAGE_LANG: 'es' }, 'rollback', 'no-existe', '1', '-y'), /Error 404: Sitio no encontrado/);
  // Mensajes informativos (este servidor no tiene sitios)
  assert.match((await cli({ MIRAGE_LANG: 'en' }, 'list')).stderr, /don't have any published sites/);
  assert.match((await cli({ MIRAGE_LANG: 'es' }, 'list')).stderr, /No tienes sitios publicados/);
});

test('CLI: mcp stdio describe las herramientas en el idioma de la CLI', async () => {
  for (const [lang, re] of [
    ['en', /Deletes a published site. It goes to the trash/],
    ['es', /Elimina un sitio publicado. Va a la papelera/],
  ] as const) {
    const child = spawn(process.execPath, [CLI, 'mcp'], { env: cliEnv({ MIRAGE_LANG: lang }), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
    child.stdin.end();
    await new Promise((r) => child.once('exit', r));
    const tools = JSON.parse(out.trim().split('\n')[0]).result.tools;
    assert.match(tools.find((x: any) => x.name === 'delete_site').description, re);
  }
});
