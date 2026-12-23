// Workspaces: permisos por rol, URLs /s/<ws>/<slug>, mover, renombrar, cuotas, papelera, MCP y CLI.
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
const ADMIN_EMAIL = 'admin@ws.local';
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
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-ws-'));
  workDir = await mkdtemp(join(tmpdir(), 'mirage-ws-cli-'));
  PORT = await freePort();
  BASE = `http://localhost:${PORT}`;
  await startServer();
  adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  adminToken = (await json('/api/tokens', { method: 'POST', cookie: adminCookie, origin: true, json: { name: 'ws' } }, 201)).token;
});

after(async () => {
  await stopServer();
  if (process.env.MIRAGE_TEST_LOG) console.log(serverLog);
  await rm(dataDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });
});

let editorTok = '';
let viewerTok = '';
let outsiderTok = '';
async function userToken(email: string, scope = 'full'): Promise<string> {
  await json('/api/users', { method: 'POST', cookie: adminCookie, origin: true, json: { email, password: 'pass-12345' } }, 201);
  const ck = await login(email, 'pass-12345');
  return (await json('/api/tokens', { method: 'POST', cookie: ck, origin: true, json: { name: 't', scope } }, 201)).token;
}
const asAdmin = (method: string, path: string, body?: unknown, expect = 200) =>
  json(path, { method, cookie: adminCookie, origin: true, ...(body !== undefined ? { json: body } : {}) }, expect);

test('workspaces: crear, miembros y roles', async () => {
  editorTok = await userToken('editor@ws.local');
  viewerTok = await userToken('viewer@ws.local');
  outsiderTok = await userToken('outsider@ws.local');
  const ws = await asAdmin('POST', '/api/workspaces', { slug: 'equipo', name: 'Equipo' }, 201);
  assert.equal(ws.workspace.slug, 'equipo');
  await asAdmin('PUT', '/api/workspaces/equipo/members', { email: 'editor@ws.local', role: 'editor' });
  const m = await asAdmin('PUT', '/api/workspaces/equipo/members', { email: 'viewer@ws.local', role: 'viewer' });
  assert.deepEqual(m.members.map((x: any) => x.role).sort(), ['editor', 'viewer']);
  // Solo el admin crea y gestiona miembros
  const deny = await json('/api/workspaces', { method: 'POST', token: editorTok, json: { slug: 'otro' } }, 403);
  assert.equal(deny.code, 'err.adminOnly');
  await json('/api/workspaces/equipo/members', { method: 'PUT', token: editorTok, json: { email: 'outsider@ws.local', role: 'owner' } }, 403);
  // Listado según membresía
  assert.deepEqual((await json('/api/workspaces', { token: editorTok })).workspaces.map((w: any) => [w.slug, w.role]), [['equipo', 'editor']]);
  assert.equal((await json('/api/workspaces', { token: outsiderTok })).workspaces.length, 0);
  await json('/api/workspaces/equipo/members', { token: outsiderTok }, 404);
  // Slug inválido o ya usado por un sitio personal
  await deployOk('ocupado', adminToken);
  assert.equal((await asAdmin('POST', '/api/workspaces', { slug: 'ocupado' }, 409)).code, 'err.workspaceSlugTaken');
  assert.equal((await asAdmin('POST', '/api/workspaces', { slug: 'Mal Slug' }, 400)).code, 'err.invalidWorkspaceSlug');
});

test('workspaces: el editor publica en /s/<ws>/<slug>; mismo nombre en otro espacio', async () => {
  const r = await deployOk('demo', editorTok, page('<p>ws demo</p>'), 'text/html', '?workspace=equipo');
  assert.equal(r.site.slug, 'equipo/demo');
  assert.equal(r.site.name, 'demo');
  assert.equal(r.site.workspace.slug, 'equipo');
  assert.equal(r.url, `${BASE}/s/equipo/demo/`);
  const live = await req('/s/equipo/demo/');
  assert.equal(live.status, 200);
  assert.match(await live.text(), /ws demo/);
  assert.equal((await req('/s/equipo/demo')).headers.get('location'), '/s/equipo/demo/');
  assert.equal((await req('/s/equipo/')).status, 404, 'no hay índice del workspace');
  assert.ok(await exists(join(dataDir, 'sites', 'equipo', 'demo', 'index.html')));
  // Referencia codificada (equipo%2Fdemo) en la API y en /s/
  await deployOk('equipo%2Fdemo', editorTok, page('<p>v2</p>'));
  assert.equal((await req('/s/equipo%2Fdemo/')).headers.get('location'), '/s/equipo/demo/');
  // El mismo nombre como sitio personal es otro sitio
  await deployOk('demo', outsiderTok, page('<p>personal</p>'));
  assert.match(await (await req('/s/demo/')).text(), /personal/);
  assert.match(await (await req('/s/equipo/demo/')).text(), /v2/);
  // Un sitio personal no puede llamarse como un workspace
  const clash = await deploy('equipo', outsiderTok);
  assert.equal(clash.status, 409);
});

test('workspaces: el lector ve pero no escribe; un no miembro no ve nada', async () => {
  const list = (await json('/api/sites?workspace=equipo', { token: viewerTok })).sites;
  assert.deepEqual(list.map((s: any) => s.slug), ['equipo/demo']);
  await json('/api/sites/demo/versions?workspace=equipo', { token: viewerTok });
  assert.equal((await req('/api/sites/demo/download?workspace=equipo', { token: viewerTok })).status, 200);
  assert.equal((await deploy('demo', viewerTok, page('x'), 'text/html', '?workspace=equipo')).status, 409);
  assert.equal((await deploy('nuevo', viewerTok, page('x'), 'text/html', '?workspace=equipo')).status, 403);
  assert.equal((await json('/api/sites/demo?workspace=equipo', { method: 'PATCH', token: viewerTok, json: { title: 'x' } }, 403)).code, 'err.workspaceRole');
  await json('/api/sites/demo?workspace=equipo', { method: 'DELETE', token: viewerTok }, 403);
  // El editor tampoco borra (eso es del dueño del workspace)
  await json('/api/sites/demo?workspace=equipo', { method: 'DELETE', token: editorTok }, 403);
  // No miembro: 404 en todo
  assert.equal((await deploy('x', outsiderTok, page('x'), 'text/html', '?workspace=equipo')).status, 404);
  await json('/api/sites/demo/versions?workspace=equipo', { token: outsiderTok }, 404);
  await json('/api/sites/demo?workspace=equipo', { method: 'DELETE', token: outsiderTok }, 404);
  assert.ok(!(await json('/api/sites', { token: outsiderTok })).sites.some((s: any) => s.workspace));
});

test('workspaces: panel — barra lateral con espacios, dashboard por rol y sección de admin', async () => {
  const html = async (path: string, cookie: string) => {
    const r = await req(path, { cookie, headers: { 'Accept-Language': 'en' } });
    assert.equal(r.status, 200, `${path} → ${r.status}`);
    return r.text();
  };
  const data = (page: string) => JSON.parse(/<script type="application\/json" id="data">(.*?)<\/script>/s.exec(page)![1]);
  const viewerCk = await login('viewer@ws.local', 'pass-12345');
  const editorCk = await login('editor@ws.local', 'pass-12345');
  const outsiderCk = await login('outsider@ws.local', 'pass-12345');

  // Barra lateral: «Nuevo sitio» arriba, Personal + el workspace (marcado como actual) y las vistas
  const v = await html('/?workspace=equipo', viewerCk);
  assert.match(v, /class="btn btn-primary sb-new js-new-site" href="\/\?workspace=equipo#new"/);
  assert.match(v, /class="nav-item space-link" href="\/" data-space=""/);
  assert.match(v, /href="\/\?workspace=equipo" data-space="equipo" title="[^"]+" aria-current="page"/);
  assert.match(v, /data-view="trash"/);
  assert.doesNotMatch(v, /id="sb-new-ws"/);
  assert.doesNotMatch(v, /<dialog id="ws-dialog"/);
  // Lector: encabezado con su rol; el diálogo de publicar existe (publica en Personal con el selector «Espacio»)
  assert.match(v, /class="role-pill" data-role="viewer"/);
  assert.match(v, /id="btn-members"/);
  assert.match(v, /<dialog id="publish"/);
  assert.match(v, /id="stage-space"/);
  const vd = data(v);
  assert.equal(vd.workspace, 'equipo');
  assert.equal(vd.role, 'viewer');
  assert.deepEqual(vd.workspaces.map((w: any) => [w.slug, w.role]), [['equipo', 'viewer']]);
  assert.ok(vd.sites.some((s: any) => s.slug === 'equipo/demo'));
  const spaces = JSON.parse(/<script type="application\/json" id="spaces">(.*?)<\/script>/s.exec(v)![1]);
  assert.deepEqual(spaces.map((w: any) => [w.slug, w.role]), [['equipo', 'viewer']]);

  // Editor: puede publicar en el workspace
  const e = await html('/?workspace=equipo', editorCk);
  assert.match(e, /<dialog id="publish"/);
  assert.match(e, /id="stage-slug-prefix"/);
  assert.equal(data(e).role, 'editor');

  // Workspace desconocido o ajeno: la página carga (estado vacío en el cliente) y no marca ningún espacio
  const unknown = await html('/?workspace=no-existe', editorCk);
  assert.equal(data(unknown).role, null);
  assert.match(unknown, /<aside class="sidebar" id="sidebar" aria-label="[^"]+" data-space="">/);
  const foreign = await html('/?workspace=equipo', outsiderCk);
  assert.equal(data(foreign).role, null);

  // Sin workspaces: solo Personal (actual) en la lista
  const plain = await html('/', outsiderCk);
  assert.match(plain, /href="\/" data-space="" aria-current="page"/);
  assert.doesNotMatch(plain, /class="btn btn-ghost btn-icon space-more"/);
  // Fuera del dashboard (ajustes) no hay espacio actual: app.js usa el último visitado
  const st = await html('/settings', viewerCk);
  assert.match(st, /data-space="">/);
  assert.match(st, /data-space="equipo"/);

  // Admin: «Nuevo workspace» y el diálogo crear/editar (con icono) en la barra lateral; pestaña Workspaces
  const a = await html('/admin', adminCookie);
  assert.match(a, /id="sb-new-ws"/);
  assert.match(a, /<dialog id="ws-dialog"/);
  assert.match(a, /name="wsicon" value="rocket"/);
  assert.match(a, /name="wscolor" value="violet"/);
  assert.match(a, /id="apanel-workspaces"/);
  assert.match(a, /id="ws-list"/);
  const ad = data(a);
  assert.ok(ad.workspaces.some((w: any) => w.slug === 'equipo' && w.usage && w.limits));
});

test('workspaces: icono "<figura>:<color>" (crear, editar, null = automático); solo el admin', async () => {
  const created = await asAdmin('POST', '/api/workspaces', { slug: 'iconos', name: 'Iconos', icon: 'rocket:teal' }, 201);
  assert.equal(created.workspace.icon, 'rocket:teal');
  for (const bad of ['rocket:pink', 'nave:teal', 'rocket', 'rocket:teal:x', 42]) {
    assert.equal((await asAdmin('PATCH', '/api/workspaces/iconos', { icon: bad }, 400)).code, 'err.invalidField');
    assert.equal((await asAdmin('POST', '/api/workspaces', { slug: 'iconos-mal', icon: bad }, 400)).code, 'err.invalidField');
  }
  assert.equal((await asAdmin('PATCH', '/api/workspaces/iconos', { icon: 'book:amber' })).workspace.icon, 'book:amber');
  // El icono se pinta en la barra lateral
  const pageHtml = await (await req('/?workspace=iconos', { cookie: adminCookie })).text();
  assert.match(pageHtml, /<span class="av ws-ic" data-avc="amber"/);
  assert.equal((await asAdmin('PATCH', '/api/workspaces/iconos', { icon: null })).workspace.icon, null);
  // Un dueño del workspace (no admin) no puede cambiarlo
  await asAdmin('PUT', '/api/workspaces/iconos/members', { email: 'editor@ws.local', role: 'owner' });
  const editorCk = await login('editor@ws.local', 'pass-12345');
  await json('/api/workspaces/iconos', { method: 'PATCH', cookie: editorCk, origin: true, json: { icon: 'star:rose' } }, 403);
  await asAdmin('DELETE', '/api/workspaces/iconos');
  const { defaultWsIcon, isWsIcon } = await import('../src/views/wsicons.ts');
  assert.ok(isWsIcon(defaultWsIcon('equipo')));
  assert.equal(defaultWsIcon('equipo'), defaultWsIcon('equipo'));
});

test('settings: 5 subsecciones, desconocida 404, /tokens → 301 /settings/tokens', async () => {
  for (const [path, marker] of [
    ['/settings', 'id="profile-form"'],
    ['/settings/preferences', 'id="pref-theme"'],
    ['/settings/security', 'id="password-form"'],
    ['/settings/tokens', 'id="tokens-list"'],
    ['/settings/connect', 'id="connect-tabs"'],
  ]) {
    const r = await req(path, { cookie: adminCookie });
    assert.equal(r.status, 200, path);
    assert.ok((await r.text()).includes(marker), `${path} sin ${marker}`);
  }
  assert.equal((await req('/settings/nada', { cookie: adminCookie })).status, 404);
  const old = await req('/tokens', { cookie: adminCookie });
  assert.equal(old.status, 301);
  assert.equal(old.headers.get('location'), '/settings/tokens');
  const anon = await req('/settings');
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get('location') || '', /^\/login\?next=%2Fsettings/);
});

test('workspaces: un editor que re-publica el sitio de un admin lo devuelve al sandbox', async () => {
  await deployOk('libre', adminToken, page('<p>a</p>'), 'text/html', '?workspace=equipo');
  await json('/api/sites/libre?workspace=equipo', { method: 'PATCH', token: adminToken, json: { sandbox: false } });
  assert.equal((await req('/s/equipo/libre/')).headers.get('content-security-policy'), null);
  await deployOk('libre', editorTok, page('<script>1</script>'), 'text/html', '?workspace=equipo');
  assert.match((await req('/s/equipo/libre/')).headers.get('content-security-policy') || '', /sandbox/);
});

test('workspaces: mover un sitio personal al workspace (301 desde la URL vieja) y volver', async () => {
  await deployOk('mover', adminToken, page('<p>mover</p>'));
  const r = await json('/api/sites/mover', { method: 'PATCH', token: adminToken, json: { workspace: 'equipo' } });
  assert.equal(r.site.slug, 'equipo/mover');
  assert.equal((await req('/s/mover/a?b=1')).headers.get('location'), '/s/equipo/mover/a?b=1');
  assert.match(await (await req('/s/equipo/mover/')).text(), /mover/);
  // Editor no puede sacarlo del workspace (necesita ser dueño)
  await json('/api/sites/mover?workspace=equipo', { method: 'PATCH', token: editorTok, json: { workspace: null } }, 403);
  const back = await json('/api/sites/mover?workspace=equipo', { method: 'PATCH', token: adminToken, json: { workspace: null, slug: 'movido' } });
  assert.equal(back.site.slug, 'movido');
  assert.equal(back.site.workspace, null);
  assert.equal((await req('/s/equipo/mover/')).headers.get('location'), '/s/movido/');
});

test('workspaces: contraseña en un sitio de workspace (cookie con su ruta)', async () => {
  await json('/api/sites/demo?workspace=equipo', { method: 'PATCH', token: editorTok, json: { visibility: 'password', password: 'secreto' } });
  const page1 = await req('/s/equipo/demo/', { headers: { Accept: 'text/html' } });
  assert.equal(page1.status, 401);
  assert.match(await page1.text(), /action="\/s\/equipo\/demo\/__auth"/);
  const r = await req('/s/equipo/demo/__auth', form({ password: 'secreto' }));
  assert.equal(r.status, 303);
  const ck = r.headers.get('set-cookie') || '';
  assert.match(ck, /^site_equipo__demo=/);
  assert.match(ck, /Path=\/s\/equipo\/demo\//);
  const ok = await req('/s/equipo/demo/', { cookie: ck.split(';')[0] });
  assert.equal(ok.status, 200);
  await json('/api/sites/demo?workspace=equipo', { method: 'PATCH', token: editorTok, json: { visibility: 'public' } });
});

test('workspaces: renombrar el workspace redirige las URLs viejas', async () => {
  const r = await asAdmin('PATCH', '/api/workspaces/equipo', { slug: 'team', name: 'Team' });
  assert.equal(r.workspace.slug, 'team');
  assert.equal((await req('/s/equipo/demo/x.css')).headers.get('location'), '/s/team/demo/x.css');
  assert.equal((await req('/s/team/demo/')).status, 200);
  assert.ok(await exists(join(dataDir, 'sites', 'team', 'demo')));
  assert.ok(!(await exists(join(dataDir, 'sites', 'equipo'))));
  // El slug viejo queda reservado como prefijo: un sitio personal no puede tomarlo
  assert.equal((await deploy('equipo', outsiderTok)).status, 409);
});

test('workspaces: cuota del workspace (no del usuario)', async () => {
  const n = (await asAdmin('GET', '/api/workspaces/team')).workspace.sites;
  assert.equal(n, 2); // demo, libre
  await asAdmin('PATCH', '/api/workspaces/team', { max_sites: 2 });
  const r = await deploy('otro', editorTok, page('x'), 'text/html', '?workspace=team');
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, 'err.maxSites');
  await asAdmin('PATCH', '/api/workspaces/team', { max_sites: null });
  // El uso del editor no incluye los sitios del workspace
  assert.equal((await json('/api/me', { token: editorTok })).usage.sites, 0);
});

test('workspaces: dueño del workspace borra y restaura; borrar el workspace manda sus sitios a la papelera del admin', async () => {
  const ownerTok = await userToken('owner@ws.local');
  await asAdmin('PUT', '/api/workspaces/team/members', { email: 'owner@ws.local', role: 'owner' });
  await deployOk('tmp', editorTok, page('t'), 'text/html', '?workspace=team');
  await json('/api/sites/tmp?workspace=team', { method: 'DELETE', token: ownerTok });
  const item = (await json('/api/trash', { token: ownerTok })).trash.find((x: any) => x.slug === 'team/tmp');
  assert.ok(item, 'el dueño ve la papelera del workspace');
  assert.equal(item.workspace, 'team');
  assert.ok(!(await json('/api/trash', { token: editorTok })).trash.length, 'el editor no');
  const back = await json(`/api/trash/${item.id}/restore`, { method: 'POST', token: ownerTok });
  assert.equal(back.site.slug, 'team/tmp');
  assert.equal((await req('/s/team/tmp/')).status, 200);

  const del = await asAdmin('DELETE', '/api/workspaces/team');
  assert.equal(del.trashed, 3); // demo, libre, tmp
  assert.equal((await req('/s/team/demo/')).status, 404);
  assert.equal((await json('/api/workspaces', { token: editorTok })).workspaces.length, 0);
  const trash = (await json('/api/trash', { token: adminToken })).trash.filter((x: any) => x.slug.startsWith('team/'));
  assert.equal(trash.length, 3);
  const demo = trash.find((x: any) => x.slug === 'team/demo');
  // Se restaura como sitio personal (el workspace ya no existe); "demo" está ocupado por el de outsider → otro nombre
  const conflict = await json(`/api/trash/${demo.id}/restore`, { method: 'POST', token: adminToken }, 409);
  assert.equal(conflict.slug, 'demo');
  const ok = await json(`/api/trash/${demo.id}/restore`, { method: 'POST', token: adminToken, json: { slug: 'demo-team' } });
  assert.equal(ok.site.slug, 'demo-team');
  assert.equal(ok.site.workspace, null);
  assert.equal((await req('/s/demo-team/')).status, 200);
  // El prefijo "team" queda libre otra vez
  await asAdmin('POST', '/api/workspaces', { slug: 'team' }, 201);
});

test('workspaces: token publish puede listar workspaces pero no gestionarlos', async () => {
  const pubTok = (await json('/api/tokens', { method: 'POST', cookie: adminCookie, origin: true, json: { name: 'p', scope: 'publish' } }, 201)).token;
  await json('/api/workspaces', { token: pubTok });
  assert.equal((await json('/api/workspaces', { method: 'POST', token: pubTok, json: { slug: 'zz' } }, 403)).code, 'err.tokenScope');
  // Un token publish actúa como usuario normal (aunque sea de un admin): necesita ser miembro
  assert.equal((await deploy('pub', pubTok, page('p'), 'text/html', '?workspace=team')).status, 404);
  await asAdmin('PUT', '/api/workspaces/team/members', { email: ADMIN_EMAIL, role: 'editor' });
  await deployOk('pub', pubTok, page('p'), 'text/html', '?workspace=team');
});

test('workspaces: al arrancar, las carpetas de workspace no se tratan como huérfanas', async () => {
  await stopServer();
  await startServer();
  adminCookie = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  assert.equal((await req('/s/team/pub/')).status, 200);
  assert.ok(!/huérfana/.test(serverLog), serverLog.split('\n').filter((l) => /huérfana/.test(l)).join('\n'));
});

// ───────────────────────── MCP remoto y CLI ─────────────────────────

const mcpCall = async (token: string, name: string, args: Record<string, unknown> = {}) =>
  (await json('/mcp', { method: 'POST', token, json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).result;
const mcpTools = async (token: string): Promise<string[]> =>
  (await json('/mcp', { method: 'POST', token, json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).result.tools.map((x: any) => x.name);

test('workspaces MCP: herramientas según el alcance del token', async () => {
  const full = await mcpTools(adminToken);
  for (const n of ['list_workspaces', 'create_workspace', 'set_workspace_member', 'remove_workspace_member', 'delete_workspace']) assert.ok(full.includes(n), `falta ${n}`);
  const pubTok = (await json('/api/tokens', { method: 'POST', cookie: adminCookie, origin: true, json: { name: 'p2', scope: 'publish' } }, 201)).token;
  const pub = await mcpTools(pubTok);
  assert.ok(pub.includes('list_workspaces'));
  for (const n of ['create_workspace', 'set_workspace_member', 'remove_workspace_member', 'delete_workspace']) assert.ok(!pub.includes(n), `${n} listado`);
  const denied = await mcpCall(pubTok, 'create_workspace', { slug: 'nope' });
  assert.equal(denied.isError, true);
  // Un no admin (token completo) recibe el error traducido
  const notAdmin = await mcpCall(editorTok, 'create_workspace', { slug: 'nope' });
  assert.equal(notAdmin.isError, true);
  assert.equal(notAdmin.content[0].text, 'Error: Admins only');
});

test('workspaces MCP: crear, miembros, publicar en /s/<ws>/<slug>/, listar, mover y borrar', async () => {
  const created = await mcpCall(adminToken, 'create_workspace', { slug: 'mcpws', name: 'MCP WS' });
  assert.ok(!created.isError, created.content[0].text);
  assert.match(created.content[0].text, new RegExp(`${BASE}/s/mcpws/`));
  const set = await mcpCall(adminToken, 'set_workspace_member', { workspace: 'mcpws', email: 'editor@ws.local', role: 'editor' });
  assert.match(set.content[0].text, /editor@ws\.local is now editor of mcpws/);

  const ws = await mcpCall(editorTok, 'list_workspaces');
  assert.match(ws.content[0].text, /MCP WS \(mcpws\) · role: editor · 0 sites · 1 member/);
  assert.match(ws.content[0].text, new RegExp(`${BASE}/s/mcpws/`));

  const pub = await mcpCall(editorTok, 'publish_html', { html: page('<p>hola ws</p>'), slug: 'hola', workspace: 'mcpws' });
  assert.ok(!pub.isError, pub.content[0].text);
  assert.match(pub.content[0].text, new RegExp(`Published: ${BASE}/s/mcpws/hola/`));
  const live = await req('/s/mcpws/hola/');
  assert.equal(live.status, 200);
  assert.match(await live.text(), /hola ws/);
  // slug "ws/nombre" sin workspace
  const md = await mcpCall(editorTok, 'publish_markdown', { markdown: '# Dos\n\nok', slug: 'mcpws/dos' });
  assert.match(md.content[0].text, new RegExp(`${BASE}/s/mcpws/dos/`));
  assert.equal((await req('/s/mcpws/dos/')).status, 200);

  // list_sites filtra por workspace
  const inWs = (await mcpCall(adminToken, 'list_sites', { workspace: 'mcpws' })).content[0].text;
  assert.match(inWs, /\/s\/mcpws\/hola\//);
  assert.match(inWs, /workspace MCP WS/);
  assert.doesNotMatch(inWs, /\/s\/team\//);
  assert.equal((await mcpCall(editorTok, 'list_sites', { workspace: '~' })).content[0].text, 'You have no personal sites.');
  assert.equal((await mcpCall(editorTok, 'list_sites', { workspace: 'team' })).isError, true, 'no es miembro de team');
  // Las herramientas de sitio aceptan workspace
  assert.match((await mcpCall(editorTok, 'list_files', { slug: 'hola', workspace: 'mcpws' })).content[0].text, /index\.html/);
  assert.equal((await mcpCall(editorTok, 'list_versions', { slug: 'hola', workspace: 'mcpws' })).isError, undefined);

  // Mover a lo personal (admin) con otro nombre: la URL vieja redirige
  const mv = await mcpCall(adminToken, 'update_site', { slug: 'dos', workspace: 'mcpws', move_to_workspace: '~', new_slug: 'dos-personal' });
  assert.ok(!mv.isError, mv.content[0].text);
  assert.match(mv.content[0].text, new RegExp(`${BASE}/s/dos-personal/`));
  assert.equal((await req('/s/mcpws/dos/')).headers.get('location'), '/s/dos-personal/');

  const rmM = await mcpCall(adminToken, 'remove_workspace_member', { workspace: 'mcpws', email: 'editor@ws.local' });
  assert.match(rmM.content[0].text, /removed from mcpws/);
  assert.equal((await mcpCall(editorTok, 'list_workspaces')).content[0].text.includes('mcpws'), false);
  const del = await mcpCall(adminToken, 'delete_workspace', { workspace: 'mcpws' });
  assert.match(del.content[0].text, /Workspace mcpws deleted\. 1 site moved to the trash/);
  assert.equal((await req('/s/mcpws/hola/')).status, 404);
});

function cliMcp(...msgs: unknown[]): Promise<any[]> {
  const env = { ...process.env, MIRAGE_URL: BASE, MIRAGE_TOKEN: adminToken, MIRAGE_LANG: 'en', HOME: workDir };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [CLI, 'mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout!.on('data', (d) => (out += d));
  for (const m of msgs) child.stdin!.write(JSON.stringify(m) + '\n');
  child.stdin!.end();
  return new Promise((r) => child.once('exit', () => r(out.trim().split('\n').map((l) => JSON.parse(l)))));
}

test('workspaces CLI: ws create/add/members/ls, -w publish, list -w, ws rm y ws delete', async () => {
  assert.match((await cli('ws', 'create', 'cliws', '--name', 'CLI WS')).stdout, new RegExp(`${BASE}/s/cliws/`));
  await cli('ws', 'add', 'cliws', 'viewer@ws.local', '--role', 'viewer');
  await cli('ws', 'add', 'cliws', 'editor@ws.local'); // editor por defecto
  const members = (await cli('ws', 'members', 'cliws')).stdout;
  assert.match(members, /viewer@ws\.local\s+.*viewer/);
  assert.match(members, /editor@ws\.local\s+.*editor/);

  const dir = join(workDir, 'site');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.html'), page('<p>desde cli ws</p>'));
  const pub = await cli('-w', 'cliws', 'publish', dir, '--slug', 'demo');
  assert.equal(pub.stdout.trim(), `${BASE}/s/cliws/demo/`);
  assert.match(await (await req('/s/cliws/demo/')).text(), /desde cli ws/);
  // Sin -w, un slug que ya trae el workspace
  await cli('publish', dir, '--slug', 'cliws/otro');
  assert.equal((await req('/s/cliws/otro/')).status, 200);

  const ls = (await cli('ws', 'ls')).stdout;
  assert.match(ls, /^SLUG\s+NAME\s+ROLE\s+SITES/m);
  assert.match(ls, /cliws\s+CLI WS\s+admin\s+2/);
  assert.match(ls, /^team\s+/m);

  const list = (await cli('list', '-w', 'cliws')).stdout;
  assert.match(list, /cliws\/demo/);
  assert.match(list, /cliws\/otro/);
  assert.doesNotMatch(list, /team\/pub/);
  assert.doesNotMatch((await cli('list', '--workspace', '~')).stdout, /cliws\//);
  assert.match((await cli('files', '-w', 'cliws', 'demo')).stdout, /index\.html/);
  assert.match((await cli('versions', 'cliws/demo')).stderr, /no previous versions/);
  await cli('-w', 'cliws', 'rm', 'otro', '-y');
  assert.equal((await req('/s/cliws/otro/')).status, 404);

  await cli('ws', 'rm', 'cliws', 'viewer@ws.local');
  assert.doesNotMatch((await cli('ws', 'members', 'cliws')).stdout, /viewer@ws\.local/);
  await assert.rejects(cli('ws', 'rm', 'cliws', 'nobody@ws.local'), /is not a member/);

  // stdio MCP: mismas herramientas de workspaces vía la API HTTP
  const msgs = await cliMcp(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_workspaces', arguments: {} } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'publish_html', arguments: { html: page('<p>stdio</p>'), slug: 'stdio', workspace: 'cliws' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_sites', arguments: { workspace: 'cliws' } } },
  );
  const tools = msgs.find((m) => m.id === 1).result.tools;
  const names = tools.map((x: any) => x.name);
  for (const n of ['list_workspaces', 'create_workspace', 'set_workspace_member', 'remove_workspace_member', 'delete_workspace']) assert.ok(names.includes(n), `stdio: falta ${n}`);
  assert.ok(tools.find((x: any) => x.name === 'publish_html').inputSchema.properties.workspace);
  assert.match(msgs.find((m) => m.id === 2).result.content[0].text, /CLI WS \(cliws\)/);
  assert.match(msgs.find((m) => m.id === 3).result.content[0].text, new RegExp(`${BASE}/s/cliws/stdio/`));
  assert.equal((await req('/s/cliws/stdio/')).status, 200);
  const sites = msgs.find((m) => m.id === 4).result.content[0].text;
  assert.match(sites, /cliws\/demo/);
  assert.doesNotMatch(sites, /team\/pub/);

  // Borrar: sin TTY ni --yes no se hace
  await assert.rejects(cli('ws', 'delete', 'cliws'), /needs confirmation/);
  const del = await cli('ws', 'delete', 'cliws', '--yes');
  assert.match(del.stderr, /Workspace "cliws" deleted\. 2 site\(s\) moved to the trash/);
  assert.equal((await req('/s/cliws/demo/')).status, 404);
});
