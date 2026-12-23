// Nota interna y etiquetas por proyecto: validación, permisos (editor edita, lector ve), color y renombrado por
// espacio, mover de espacio, publicar con etiquetas, evento de configuración, MCP (HTTP) y CLI (comandos y MCP stdio).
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
const ADMIN_EMAIL = 'admin@tags.local';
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
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-tags-'));
  workDir = await mkdtemp(join(tmpdir(), 'mirage-tags-cli-'));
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
  adminToken = (await asAdmin('POST', '/api/tokens', { name: 'tags' }, 201)).token;
  await asAdmin('POST', '/api/workspaces', { slug: 'equipo', name: 'Equipo' }, 201);
  // Usuarios por invitación (aceptada en la página, como lo haría la persona)
  for (const [email, role] of [['editor@tags.local', 'editor'], ['viewer@tags.local', 'viewer'], ['outsider@tags.local', '']]) {
    const { url } = await asAdmin('POST', '/api/invites', { email, workspaces: role ? [{ workspace: 'equipo', role }] : [], send: false }, 201);
    const r = await req(new URL(url).pathname, { method: 'POST', body: new URLSearchParams({ name: email.split('@')[0], password: 'password-123', password2: 'password-123' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 303, `aceptar ${email} → ${r.status}`);
  }
  editorCookie = await loginCookie('editor@tags.local', 'password-123');
  viewerCookie = await loginCookie('viewer@tags.local', 'password-123');
  outsiderCookie = await loginCookie('outsider@tags.local', 'password-123');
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


async function mcpCall(name: string, args: Record<string, unknown>, token = adminToken): Promise<{ text: string; isError: boolean }> {
  const r = await json('/mcp', {
    method: 'POST',
    token,
    headers: { Accept: 'application/json, text/event-stream' },
    json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  if (r.error) return { text: r.error.message, isError: true };
  return { text: r.result.content[0].text as string, isError: !!r.result.isError };
}
const patch = (slug: string, body: unknown, cookie = adminCookie, expect = 200) =>
  json(`/api/sites/${encodeURIComponent(slug)}`, { method: 'PATCH', cookie, json: body }, expect);

test('nota: guardar, quién y cuándo, limpiar y límite', async () => {
  await publish('nota', '<h1>n</h1>');
  const { site } = await patch('nota', { note: '  Propuesta v2 para el cliente X\r\npendiente  ' });
  assert.equal(site.note, 'Propuesta v2 para el cliente X\npendiente');
  assert.equal(site.note_by.email, ADMIN_EMAIL);
  assert.ok(site.note_at);
  const cleared = (await patch('nota', { note: '' })).site;
  assert.equal(cleared.note, null);
  assert.equal(cleared.note_by, null);
  const long = await patch('nota', { note: 'x'.repeat(1001) }, adminCookie, 400);
  assert.match(JSON.stringify(long), /1000/);
  await patch('nota', { note: 5 }, adminCookie, 400);
  // Nunca en la página publicada
  await patch('nota', { note: 'secreto-interno' });
  assert.doesNotMatch(await view('/s/nota/'), /secreto-interno/);
});

test('etiquetas: reemplazar, agregar, quitar, sin duplicados, límites', async () => {
  await publish('tagged', '<h1>t</h1>');
  let s = (await patch('tagged', { tags: ['Cliente X', '#propuesta', 'cliente x'] })).site;
  assert.deepEqual(s.tags.map((x: any) => x.name), ['Cliente X', 'propuesta']);
  assert.ok(s.tags.every((x: any) => ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'].includes(x.color)));
  s = (await patch('tagged', { add_tags: ['urgente', 'PROPUESTA'], remove_tags: ['cliente x'] })).site;
  assert.deepEqual(s.tags.map((x: any) => x.name), ['propuesta', 'urgente']);
  s = (await patch('tagged', { tags: 'a, b' })).site;
  assert.deepEqual(s.tags.map((x: any) => x.name), ['a', 'b']);
  await patch('tagged', { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, adminCookie, 400);
  await patch('tagged', { tags: ['x'.repeat(33)] }, adminCookie, 400);
  await patch('tagged', { tags: [''] }, adminCookie, 400);
  await patch('tagged', { tags: 7 }, adminCookie, 400);
  s = (await patch('tagged', { tags: [] })).site;
  assert.deepEqual(s.tags, []);
  // Una etiqueta que ya existe en el espacio conserva cómo se escribe
  await patch('tagged', { tags: ['Diseño'] });
  await publish('tagged2', '<h1>t2</h1>');
  s = (await patch('tagged2', { tags: ['diseño'] })).site;
  assert.deepEqual(s.tags.map((x: any) => x.name), ['Diseño']);
  // Cambiar la configuración de etiquetas/nota deja un evento con esos campos
  const meta = sqlite((d) => d.prepare("SELECT meta FROM events WHERE type = 'settings' AND site_slug = 'tagged2' ORDER BY id DESC").get() as { meta: string });
  assert.deepEqual(JSON.parse(meta.meta), { fields: ['tags'] });
});

test('permisos: el editor etiqueta, el lector solo ve, un token publish no edita', async () => {
  await publish('equipo/brief', '<h1>b</h1>', editorCookie);
  const s = (await patch('equipo/brief', { tags: ['cliente'], note: 'del editor' }, editorCookie)).site;
  assert.equal(s.note_by.email, 'editor@tags.local');
  await patch('equipo/brief', { tags: ['otra'] }, viewerCookie, 403);
  const list = await json('/api/sites?workspace=equipo', { cookie: viewerCookie });
  assert.deepEqual(list.sites[0].tags.map((x: any) => x.name), ['cliente']);
  assert.equal(list.sites[0].note, 'del editor');
  await json('/api/tags?workspace=equipo', { cookie: outsiderCookie }, 404);
  await json('/api/tags', { method: 'PATCH', cookie: viewerCookie, json: { workspace: 'equipo', name: 'cliente', color: 'red' } }, 403);
  const pub = (await asAdmin('POST', '/api/tokens', { name: 'pub', scope: 'publish' }, 201)).token;
  await json('/api/sites/tagged', { method: 'PATCH', token: pub, json: { tags: ['x'] } }, 403);
  const m = await mcpCall('update_tag', { name: 'cliente', workspace: 'equipo', color: 'red' }, pub);
  assert.ok(m.isError);
});

test('espacio: listar, color, renombrar/fusionar, y mover un sitio de espacio', async () => {
  await publish('equipo/a', '<h1>a</h1>', editorCookie);
  await publish('equipo/b', '<h1>b</h1>', editorCookie);
  await patch('equipo/a', { tags: ['Diseño', 'v1'] }, editorCookie);
  await patch('equipo/b', { tags: ['diseno', 'v1'] }, editorCookie);
  let tags = (await json('/api/tags?workspace=equipo', { cookie: viewerCookie })).tags;
  assert.deepEqual(tags.map((x: any) => [x.name, x.count]), [['cliente', 1], ['diseno', 1], ['Diseño', 1], ['v1', 2]].sort((a, b) => String(a[0]).localeCompare(String(b[0]))) as any);
  // Color: en todo el espacio
  const c = await json('/api/tags', { method: 'PATCH', cookie: editorCookie, json: { workspace: 'equipo', name: 'V1', color: 'purple' } });
  assert.deepEqual(c.tag, { name: 'v1', color: 'purple', sites: 0 });
  const site = (await json('/api/sites?workspace=equipo', { cookie: editorCookie })).sites.find((x: any) => x.slug === 'equipo/a');
  assert.equal(site.tags.find((x: any) => x.name === 'v1').color, 'purple');
  // Renombrar «diseno» a «Diseño» fusiona (b ya no tiene dos)
  const r = await json('/api/tags', { method: 'PATCH', cookie: editorCookie, json: { site: 'equipo/b', name: 'diseno', new_name: 'Diseño' } });
  assert.equal(r.tag.name, 'Diseño');
  tags = (await json('/api/tags?workspace=equipo', { cookie: editorCookie })).tags;
  assert.equal(tags.find((x: any) => x.name === 'Diseño').count, 2);
  assert.equal(tags.find((x: any) => x.name === 'diseno'), undefined);
  await json('/api/tags', { method: 'PATCH', cookie: editorCookie, json: { workspace: 'equipo', name: 'no-existe', color: 'red' } }, 404);
  await json('/api/tags', { method: 'PATCH', cookie: editorCookie, json: { workspace: 'equipo', name: 'v1', color: 'pink' } }, 400);
  // Personal del admin: otro espacio, otras etiquetas
  const mine = (await json('/api/tags?workspace=personal', { cookie: adminCookie })).tags.map((x: any) => x.name);
  assert.ok(mine.includes('Diseño') && !mine.includes('v1'));
  // Mover a Personal: las etiquetas viajan con el sitio; el color es el del espacio nuevo
  const moved = (await patch('equipo/a', { workspace: null })).site;
  assert.equal(moved.slug, 'a');
  assert.deepEqual(moved.tags.map((x: any) => x.name), ['Diseño', 'v1']);
  assert.notEqual(moved.tags.find((x: any) => x.name === 'v1').color, undefined);
});

test('publicar con etiquetas y nota (API, MCP y CLI)', async () => {
  const r = await req('/api/sites/conetiq/deploy?tags=propuesta,cliente-y&note=Primer%20borrador', { method: 'POST', cookie: adminCookie, body: '<h1>c</h1>', headers: { 'Content-Type': 'text/html' } });
  assert.equal(r.status, 201);
  const s = (await r.json()).site;
  assert.deepEqual(s.tags.map((x: any) => x.name), ['cliente-y', 'propuesta']);
  assert.equal(s.note, 'Primer borrador');
  // Re-publicar con otra etiqueta: se agrega a las que ya tiene
  const r2 = await req('/api/sites/conetiq/deploy?tags=v2', { method: 'POST', cookie: adminCookie, body: '<h1>c2</h1>', headers: { 'Content-Type': 'text/html' } });
  assert.deepEqual((await r2.json()).site.tags.map((x: any) => x.name), ['cliente-y', 'propuesta', 'v2']);
  const bad = await req('/api/sites/malo/deploy?tags=' + 'x'.repeat(40), { method: 'POST', cookie: adminCookie, body: '<h1>m</h1>', headers: { 'Content-Type': 'text/html' } });
  assert.equal(bad.status, 400);
  assert.equal((await json('/api/sites', { cookie: adminCookie })).sites.find((x: any) => x.slug === 'malo'), undefined, 'no se crea si las etiquetas no valen');

  // MCP HTTP
  let m = await mcpCall('publish_html', { html: '<h1>mcp</h1>', slug: 'mcp-tags', tags: ['agente'], note: 'desde MCP' });
  assert.ok(!m.isError, m.text);
  assert.match(m.text, /agente/);
  m = await mcpCall('update_site', { slug: 'mcp-tags', add_tags: ['revisar'], note: 'Revisado por el agente' });
  assert.match(m.text, /agente, revisar/);
  assert.match(m.text, /Revisado por el agente/);
  m = await mcpCall('list_sites', { tag: 'revisar' });
  assert.match(m.text, /mcp-tags/);
  assert.match(m.text, /#agente #revisar/);
  assert.doesNotMatch(m.text, /conetiq/);
  m = await mcpCall('list_tags', {});
  assert.match(m.text, /- agente \(\w+\) · 1 site/);
  m = await mcpCall('update_tag', { name: 'agente', color: 'teal' });
  assert.match(m.text, /agente \(teal\)/);
  m = await mcpCall('list_tags', { workspace: 'equipo' });
  assert.match(m.text, /Diseño/);

  // CLI
  let c = await cli(['tag', 'mcp-tags', 'cli-tag', '--rm', 'revisar']);
  assert.equal(c.code, 0, c.stderr);
  assert.match(c.stderr + c.stdout, /mcp-tags: agente, cli-tag/);
  c = await cli(['note', 'mcp-tags', 'Nota', 'desde', 'la', 'CLI']);
  assert.equal(c.code, 0, c.stderr);
  c = await cli(['note', 'mcp-tags']);
  assert.match(c.stdout, /Nota desde la CLI/);
  c = await cli(['list', '--tag', 'cli-tag']);
  assert.equal(c.code, 0, c.stderr);
  assert.match(c.stdout, /mcp-tags/);
  assert.doesNotMatch(c.stdout, /conetiq/);
  assert.match(c.stdout, /TAGS/);
  c = await cli(['tags']);
  assert.match(c.stdout, /cli-tag/);
  c = await cli(['tags', 'rename', 'cli-tag', 'cli']);
  assert.equal(c.code, 0, c.stderr);
  c = await cli(['tag', 'mcp-tags', '--clear']);
  assert.match(c.stderr + c.stdout, /no tags/);
  c = await cli(['note', 'mcp-tags', '--clear']);
  assert.equal(c.code, 0, c.stderr);
  const s2 = (await json('/api/sites', { cookie: adminCookie })).sites.find((x: any) => x.slug === 'mcp-tags');
  assert.equal(s2.note, null);
  assert.deepEqual(s2.tags, []);
  // Publicar desde la CLI con etiquetas y nota
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(workDir, 'cli-page.html'), '<h1>cli</h1>');
  c = await cli(['publish', 'cli-page.html', '--tag', 'a', '--tag', 'b,c', '--note', 'hola']);
  assert.equal(c.code, 0, c.stderr);
  const s3 = (await json('/api/sites', { cookie: adminCookie })).sites.find((x: any) => x.slug === 'cli-page');
  assert.deepEqual(s3.tags.map((x: any) => x.name), ['a', 'b', 'c']);
  assert.equal(s3.note, 'hola');
});

test('MCP stdio de la CLI: update_site, list_tags y list_sites con tag', async () => {
  const child = spawn(process.execPath, [CLI, 'mcp'], { cwd: workDir, env: { ...process.env, HOME: workDir, XDG_CONFIG_HOME: workDir, MIRAGE_URL: BASE, MIRAGE_TOKEN: adminToken, LANG: 'en_US.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiters = new Map<number, (v: any) => void>();
  child.stdout!.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      waiters.get(msg.id)?.(msg);
    }
  });
  let id = 0;
  const call = (method: string, params: unknown) =>
    new Promise<any>((res) => {
      const n = ++id;
      waiters.set(n, res);
      child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  try {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const tools = (await call('tools/list', {})).result.tools.map((x: any) => x.name);
    assert.ok(tools.includes('list_tags') && tools.includes('update_tag'));
    const u = await call('tools/call', { name: 'update_site', arguments: { slug: 'tagged2', add_tags: ['stdio'], note: 'nota stdio' } });
    assert.match(u.result.content[0].text, /Tags: Diseño, stdio/);
    assert.match(u.result.content[0].text, /Note: nota stdio/);
    const l = await call('tools/call', { name: 'list_sites', arguments: { tag: 'stdio' } });
    assert.match(l.result.content[0].text, /tagged2/);
    assert.doesNotMatch(l.result.content[0].text, /conetiq/);
    const t = await call('tools/call', { name: 'list_tags', arguments: {} });
    assert.match(t.result.content[0].text, /stdio/);
  } finally {
    child.kill();
  }
});

test('panel: el formulario de configuración tiene nota y etiquetas; la lista recibe tags', async () => {
  const html = await (await req('/', { cookie: adminCookie })).text();
  assert.match(html, /name="note"/);
  assert.match(html, /id="settings-tags-input"/);
  const css = await (await req('/static/app.css')).text();
  assert.match(css, /\.tag-purple/);
});
