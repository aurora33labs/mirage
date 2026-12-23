// Invitaciones, restablecer contraseña y correo: enlaces de un solo uso (48 h / 1 h), solo hash en la base,
// acceso a workspaces al aceptar, Resend del entorno con prioridad sobre SMTP, contraseña SMTP cifrada, MCP y CLI.
// Un servidor HTTP falso hace de API de Resend (RESEND_API_URL) para capturar los correos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'cli', 'mirage.mjs');
const ADMIN_EMAIL = 'admin@inv.local';
const ADMIN_PASSWORD = 'admin-pass-123';

let server: ChildProcess | undefined;
let serverLog = '';
let dataDir = '';
let workDir = '';
let BASE = '';
let adminCookie = '';
let adminToken = '';

// ----- Resend falso -----
type Sent = { auth: string; from: string; to: string[]; subject: string; text: string; html: string };
const outbox: Sent[] = [];
let resend: Server;
let RESEND_URL = '';
/** Los correos a estas direcciones fallan con 422 (para probar el error). */
const FAIL_TO = 'bounce@inv.local';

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
const asAdmin = (method: string, path: string, body?: unknown, expect = 200) =>
  json(path, { method, cookie: adminCookie, origin: true, ...(body === undefined ? {} : { json: body }) }, expect);
const form = (o: Record<string, string>, cookie?: string) => ({
  method: 'POST',
  origin: true,
  cookie,
  body: new URLSearchParams(o),
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
});
async function login(email: string, password: string): Promise<Response> {
  return req('/login', form({ email, password, next: '/' }));
}
async function loginCookie(email: string, password: string): Promise<string> {
  const r = await login(email, password);
  assert.equal(r.status, 303, `login ${email} → ${r.status}`);
  return sidOf(r)!;
}
const sidOf = (r: Response) => {
  const m = /sid=([^;]+)/.exec(r.headers.get('set-cookie') || '');
  return m && m[1] ? `sid=${m[1]}` : undefined;
};
function sqlite<T>(fn: (db: DatabaseSync) => T): T {
  const d = new DatabaseSync(join(dataDir, 'db.sqlite'));
  try {
    d.exec('PRAGMA busy_timeout = 5000;');
    return fn(d);
  } finally {
    d.close();
  }
}
const tokenOf = (url: string) => url.slice(url.lastIndexOf('/') + 1);
/** Último correo enviado a `to` (espera un poco: «olvidé mi contraseña» envía sin bloquear la respuesta). */
async function mailTo(to: string, timeout = 2000): Promise<Sent | undefined> {
  const end = Date.now() + timeout;
  for (;;) {
    const m = outbox.filter((x) => x.to.includes(to)).pop();
    if (m || Date.now() > end) return m;
    await sleep(50);
  }
}
const linkIn = (m: Sent, kind: 'invite' | 'reset') => {
  const r = new RegExp(`${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/${kind}/[A-Za-z0-9_-]+`).exec(m.text);
  assert.ok(r, `sin enlace /${kind}/ en el correo:\n${m.text}`);
  return r[0];
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'mirage-inv-'));
  workDir = await mkdtemp(join(tmpdir(), 'mirage-inv-cli-'));
  resend = createHttpServer((rq, rs) => {
    let b = '';
    rq.on('data', (c) => (b += c));
    rq.on('end', () => {
      const m = JSON.parse(b || '{}');
      if (rq.url !== '/emails' || rq.method !== 'POST') return void rs.writeHead(404).end();
      if ((m.to || []).includes(FAIL_TO)) return void rs.writeHead(422, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: 'The to address is invalid' }));
      outbox.push({ auth: rq.headers.authorization || '', ...m });
      rs.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: `m${outbox.length}` }));
    });
  });
  await new Promise<void>((r) => resend.listen(0, '127.0.0.1', () => r()));
  const ra = resend.address();
  RESEND_URL = `http://127.0.0.1:${typeof ra === 'object' && ra ? ra.port : 0}`;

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
    RESEND_API_KEY: 're_test_key',
    RESEND_API_URL: RESEND_URL,
    MAIL_FROM: 'Mirage <no-reply@inv.local>',
    NODE_NO_WARNINGS: '1',
  };
  for (const k of ['RAILWAY_PUBLIC_DOMAIN', 'NODE_TEST_CONTEXT', 'TRUST_PROXY']) delete env[k];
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
  adminToken = (await asAdmin('POST', '/api/tokens', { name: 'inv' }, 201)).token;
  await asAdmin('POST', '/api/workspaces', { slug: 'producto', name: 'Producto' }, 201);
  await asAdmin('POST', '/api/workspaces', { slug: 'mkt', name: 'Marketing' }, 201);
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server!.once('exit', r));
    server.kill('SIGTERM');
    await Promise.race([exited, sleep(3000)]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  resend?.close();
  if (process.env.MIRAGE_TEST_LOG) console.log(serverLog);
  await rm(dataDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });
});

test('correo: Resend del entorno tiene prioridad; SMTP se guarda cifrado y la contraseña nunca sale', async () => {
  let mail = (await asAdmin('GET', '/api/mail')).mail;
  assert.equal(mail.provider, 'resend');
  assert.equal(mail.from, 'Mirage <no-reply@inv.local>');
  assert.equal(mail.smtp, null);

  mail = (await asAdmin('PUT', '/api/mail', { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'u', pass: 's3cret-pass', from: 'Mirage <a@example.com>' })).mail;
  assert.equal(mail.provider, 'resend', 'con RESEND_API_KEY definida, Resend sigue mandando');
  assert.deepEqual(mail.smtp, { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'u', from: 'Mirage <a@example.com>', hasPass: true });
  assert.ok(!JSON.stringify(await asAdmin('GET', '/api/mail')).includes('s3cret'));
  const stored = sqlite((d) => (d.prepare("SELECT value FROM settings WHERE key = 'smtp.pass'").get() as { value: string }).value);
  assert.ok(stored.startsWith('v1:') && !stored.includes('s3cret'), 'contraseña cifrada en la base');

  // Sin `pass` se conserva; '' la borra; host vacío quita todo
  mail = (await asAdmin('PUT', '/api/mail', { host: 'smtp.example.com', port: 465, security: 'tls', user: 'u', from: 'a@example.com' })).mail;
  assert.equal(mail.smtp.hasPass, true);
  assert.equal(mail.smtp.port, 465);
  assert.equal((await asAdmin('PUT', '/api/mail', { host: 'smtp.example.com', port: 465, from: 'nope' }, 400)).code, 'err.invalidField');
  assert.equal((await asAdmin('PUT', '/api/mail', { host: '' })).mail.smtp, null);
  assert.equal(sqlite((d) => (d.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'smtp.%'").get() as { n: number }).n), 0);

  // Solo sesión de admin
  assert.equal((await json('/api/mail', { token: adminToken }, 403)).code, 'err.sessionRequired');

  // Correo de prueba al admin
  const r = await asAdmin('POST', '/api/mail/test');
  assert.equal(r.to, ADMIN_EMAIL);
  const m = await mailTo(ADMIN_EMAIL);
  assert.ok(m);
  assert.equal(m.auth, 'Bearer re_test_key');
  assert.equal(m.from, 'Mirage <no-reply@inv.local>');
});

test('invitar: por correo y con enlace; un solo uso; acceso a workspaces; solo el hash en la base', async () => {
  const r = await asAdmin('POST', '/api/invites', { email: 'Ana@Empresa.com', workspaces: [{ workspace: 'producto', role: 'editor' }, { workspace: 'mkt', role: 'viewer' }] }, 201);
  assert.equal(r.existing, false);
  assert.equal(r.invite.email, 'ana@empresa.com');
  assert.equal(r.invite.status, 'pending');
  assert.deepEqual(r.invite.access.map((a: any) => `${a.workspace}:${a.role}`).sort(), ['mkt:viewer', 'producto:editor']);
  assert.deepEqual(r.mail, { sent: true });
  const hours = (new Date(r.invite.expires_at).getTime() - Date.now()) / 3600_000;
  assert.ok(hours > 47.9 && hours <= 48, `caduca en 48 h (${hours})`);
  const token = tokenOf(r.url);
  assert.ok(r.url.startsWith(`${BASE}/invite/`) && token.length >= 40);

  // El correo lleva el mismo enlace; en la base no está el token
  const m = await mailTo('ana@empresa.com');
  assert.ok(m);
  assert.equal(linkIn(m, 'invite'), r.url);
  assert.match(m.subject, /invited you/);
  assert.ok(m.html.includes(r.url));
  const dump = sqlite((d) => JSON.stringify(d.prepare('SELECT * FROM invites').all()));
  assert.ok(!dump.includes(token), 'el token no se guarda en claro');

  // Página: sin Referer hacia otros orígenes ni caché
  const pg = await req(`/invite/${token}`);
  assert.equal(pg.status, 200);
  assert.equal(pg.headers.get('referrer-policy'), 'same-origin');
  assert.equal(pg.headers.get('cache-control'), 'no-store');
  const html = await pg.text();
  assert.ok(html.includes('ana@empresa.com') && html.includes('Producto') && html.includes('Marketing'));

  // Validación y CSRF
  assert.equal((await req(`/invite/${token}`, { method: 'POST', body: new URLSearchParams({ name: 'Ana', password: 'password-123', password2: 'password-123' }) })).status, 403);
  assert.equal((await req(`/invite/${token}`, form({ name: '', password: 'password-123', password2: 'password-123' }))).status, 400);
  assert.equal((await req(`/invite/${token}`, form({ name: 'Ana', password: 'short', password2: 'short' }))).status, 400);
  assert.equal((await req(`/invite/${token}`, form({ name: 'Ana', password: 'password-123', password2: 'password-999' }))).status, 400);

  // Aceptar: entra directo al primer workspace
  const ok = await req(`/invite/${token}`, form({ name: 'Ana Pérez', password: 'password-123', password2: 'password-123' }));
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), '/?workspace=producto');
  const cookie = sidOf(ok)!;
  const me = await json('/api/me', { cookie });
  assert.equal(me.user.email, 'ana@empresa.com');
  assert.equal(me.user.name, 'Ana Pérez');
  assert.equal(me.user.role, 'user');
  assert.deepEqual(me.workspaces.map((w: any) => `${w.slug}:${w.role}`).sort(), ['mkt:viewer', 'producto:editor']);

  // Un solo uso
  assert.equal((await req(`/invite/${token}`)).status, 410);
  assert.equal((await req(`/invite/${token}`, form({ name: 'X', password: 'password-123', password2: 'password-123' }))).status, 410);
  const list = (await asAdmin('GET', '/api/invites')).invites;
  assert.equal(list.find((i: any) => i.email === 'ana@empresa.com').status, 'accepted');

  // El log no tiene el token completo
  assert.ok(!serverLog.includes(token), 'token en el log');
});

test('invitar: «Todos los workspaces» son los que existen ahora; reinvitar, renovar y revocar anulan el enlace anterior', async () => {
  const a = await asAdmin('POST', '/api/invites', { email: 'todos@inv.local', workspaces: [{ workspace: '*', role: 'viewer' }], send: false }, 201);
  assert.equal(a.mail, null);
  assert.deepEqual(a.invite.access.map((x: any) => x.workspace).sort(), ['mkt', 'producto']);
  await asAdmin('POST', '/api/workspaces', { slug: 'despues', name: 'Después' }, 201);

  // Invitar otra vez al mismo correo reemplaza la anterior
  const b = await asAdmin('POST', '/api/invites', { email: 'todos@inv.local', workspaces: [{ workspace: '*', role: 'viewer' }], send: false }, 201);
  assert.equal((await req(`/invite/${tokenOf(a.url)}`)).status, 410);
  assert.deepEqual(b.invite.access.map((x: any) => x.workspace).sort(), ['despues', 'mkt', 'producto']);
  assert.equal((await asAdmin('GET', '/api/invites')).invites.filter((i: any) => i.email === 'todos@inv.local').length, 1);

  // Renovar: enlace nuevo, el anterior deja de servir
  const c = await asAdmin('POST', `/api/invites/${b.invite.id}/renew`, { send: false });
  assert.notEqual(c.url, b.url);
  assert.equal((await req(`/invite/${tokenOf(b.url)}`)).status, 410);
  assert.equal((await req(`/invite/${tokenOf(c.url)}`)).status, 200);

  // Caducada: 410 con la página de «pide una nueva»; se puede renovar
  sqlite((d) => d.prepare("UPDATE invites SET expires_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(b.invite.id));
  const exp = await req(`/invite/${tokenOf(c.url)}`);
  assert.equal(exp.status, 410);
  assert.match(await exp.text(), /Ask Admin for a new one/, 'dice a quién pedir una nueva');
  assert.equal((await asAdmin('GET', '/api/invites')).invites.find((i: any) => i.id === b.invite.id).status, 'expired');
  const d = await asAdmin('POST', `/api/invites/${b.invite.id}/renew`, { send: true });
  assert.equal(d.mail.sent, true);
  assert.equal(linkIn((await mailTo('todos@inv.local'))!, 'invite'), d.url);

  // Revocar
  await asAdmin('DELETE', `/api/invites/${b.invite.id}`);
  assert.equal((await req(`/invite/${tokenOf(d.url)}`)).status, 410);
  assert.equal((await asAdmin('DELETE', `/api/invites/${b.invite.id}`, undefined, 404)).code, 'err.inviteNotFound');
  assert.ok(!(await asAdmin('GET', '/api/invites')).invites.some((i: any) => i.id === b.invite.id));
});

test('invitar: correo que ya tiene cuenta, admin, errores de correo y permisos', async () => {
  // Ya tiene cuenta: se le agrega al workspace sin enlace
  await asAdmin('POST', '/api/users', { email: 'existe@inv.local', password: 'password-123' }, 201);
  const r = await asAdmin('POST', '/api/invites', { email: 'existe@inv.local', workspaces: [{ workspace: 'mkt', role: 'owner' }] });
  assert.equal(r.existing, true);
  assert.deepEqual(r.added, [{ workspace: 'mkt', name: 'Marketing', role: 'owner' }]);
  assert.ok(!('url' in r));
  assert.equal((await asAdmin('POST', '/api/invites', { email: 'existe@inv.local' }, 409)).code, 'err.userExists');

  // Validación
  assert.equal((await asAdmin('POST', '/api/invites', { email: 'nope' }, 400)).code, 'err.invalidEmail');
  assert.equal((await asAdmin('POST', '/api/invites', { email: 'x@inv.local', workspaces: [{ workspace: 'mkt', role: 'boss' }] }, 400)).code, 'err.invalidField');
  assert.equal((await asAdmin('POST', '/api/invites', { email: 'x@inv.local', workspaces: [{ workspace: 'nada', role: 'viewer' }] }, 404)).code, 'err.workspaceNotFound');

  // Administrador: sin workspaces; al aceptar es admin
  const adm = await asAdmin('POST', '/api/invites', { email: 'jefa@inv.local', admin: true, workspaces: [{ workspace: 'mkt', role: 'viewer' }], send: false }, 201);
  assert.equal(adm.invite.role, 'admin');
  assert.deepEqual(adm.invite.access, []);
  const ok = await req(`/invite/${tokenOf(adm.url)}`, form({ name: 'Jefa', password: 'password-123', password2: 'password-123' }));
  assert.equal(ok.headers.get('location'), '/');
  assert.equal((await json('/api/me', { cookie: sidOf(ok)! })).user.role, 'admin');

  // El correo falla: la invitación existe igual y el enlace se entrega
  const bad = await asAdmin('POST', '/api/invites', { email: FAIL_TO }, 201);
  assert.equal(bad.mail.sent, false);
  assert.match(bad.mail.error, /The to address is invalid/);
  assert.equal((await req(`/invite/${tokenOf(bad.url)}`)).status, 200);

  // Permisos: no admin 403; con token se puede invitar, pero no a un admin
  const userCookie = await loginCookie('existe@inv.local', 'password-123');
  assert.equal((await json('/api/invites', { method: 'POST', cookie: userCookie, origin: true, json: { email: 'z@inv.local' } }, 403)).code, 'err.adminOnly');
  assert.equal((await json('/api/invites', { cookie: userCookie }, 403)).code, 'err.adminOnly');
  assert.equal((await json('/api/invites', { method: 'POST', token: adminToken, json: { email: 'z@inv.local', admin: true } }, 403)).code, 'err.sessionRequired');
  const viaTok = await json('/api/invites', { method: 'POST', token: adminToken, json: { email: 'z@inv.local', workspaces: [{ workspace: 'mkt', role: 'viewer' }], send: false } }, 201);
  assert.equal(viaTok.invite.role, 'user');
});

test('olvidé mi contraseña: misma respuesta exista o no; enlace de 1 h, un solo uso y cierra las sesiones', async () => {
  await asAdmin('POST', '/api/users', { email: 'olvido@inv.local', password: 'password-old1' }, 201);
  const oldCookie = await loginCookie('olvido@inv.local', 'password-old1');

  const loginHtml = await (await req('/login')).text();
  assert.ok(loginHtml.includes('href="/forgot"'), 'el login enlaza a /forgot cuando hay correo');

  const a = await req('/forgot', form({ email: 'olvido@inv.local' }));
  const b = await req('/forgot', form({ email: 'nadie@inv.local' }));
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const strip = (s: string) => s.replace(/olvido@inv\.local|nadie@inv\.local/g, 'X');
  assert.equal(strip(await a.text()), strip(await b.text()), 'no revela si la cuenta existe');
  const m = await mailTo('olvido@inv.local');
  assert.ok(m, 'llegó el correo');
  assert.ok(!(await mailTo('nadie@inv.local', 300)));
  const url = linkIn(m, 'reset');
  const token = tokenOf(url);
  const row = sqlite((d) => d.prepare('SELECT * FROM password_resets').all() as { token_hash: string; expires_at: string }[]);
  assert.equal(row.length, 1);
  assert.ok(!JSON.stringify(row).includes(token));
  const mins = (new Date(row[0].expires_at).getTime() - Date.now()) / 60_000;
  assert.ok(mins > 59 && mins <= 60, `caduca en 1 h (${mins})`);

  const pg = await req(`/reset/${token}`);
  assert.equal(pg.status, 200);
  assert.equal(pg.headers.get('referrer-policy'), 'same-origin');
  assert.equal((await req(`/reset/${token}`, form({ password: 'password-new1', password2: 'otra-cosa-1' }))).status, 400);
  const ok = await req(`/reset/${token}`, form({ password: 'password-new1', password2: 'password-new1' }));
  assert.equal(ok.status, 303);
  assert.ok(sidOf(ok));
  // Sesiones anteriores cerradas; contraseña nueva vale, la vieja no; enlace usado
  assert.equal((await req('/api/me', { cookie: oldCookie })).status, 401);
  assert.equal((await login('olvido@inv.local', 'password-old1')).status, 401);
  assert.equal((await login('olvido@inv.local', 'password-new1')).status, 303);
  assert.equal((await req(`/reset/${token}`)).status, 410);
  assert.equal((await req('/reset/inventado')).status, 410);
});

test('admin → restablecer contraseña: enlace para copiar y por correo; un enlace nuevo anula el anterior', async () => {
  const u = (await asAdmin('POST', '/api/users', { email: 'reset@inv.local', password: 'password-123' }, 201)).user;
  const a = await asAdmin('POST', `/api/users/${u.id}/reset-link`, { send: false });
  assert.equal(a.mail, null);
  assert.ok(a.url.startsWith(`${BASE}/reset/`));
  const b = await asAdmin('POST', `/api/users/${u.id}/reset-link`, {});
  assert.equal(b.mail.sent, true);
  assert.equal(linkIn((await mailTo('reset@inv.local'))!, 'reset'), b.url);
  assert.equal((await req(`/reset/${tokenOf(a.url)}`)).status, 410);
  assert.equal((await req(`/reset/${tokenOf(b.url)}`)).status, 200);
  // Solo sesión (está bajo /users) y nunca para cuentas desactivadas
  assert.equal((await json(`/api/users/${u.id}/reset-link`, { method: 'POST', token: adminToken, json: {} }, 403)).code, 'err.sessionRequired');
  await asAdmin('PATCH', `/api/users/${u.id}`, { disabled: true });
  assert.equal((await asAdmin('POST', `/api/users/${u.id}/reset-link`, {}, 409)).code, 'err.userDisabled');
  assert.equal((await req(`/reset/${tokenOf(b.url)}`)).status, 410);
});

test('MCP y CLI: invite_user, list_invites, revoke_invite; mirage invite / invites', async () => {
  const call = async (name: string, args: unknown) =>
    (await json('/mcp', { method: 'POST', token: adminToken, json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).result;
  const tools = (await json('/mcp', { method: 'POST', token: adminToken, json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).result.tools.map((x: any) => x.name);
  for (const n of ['invite_user', 'list_invites', 'revoke_invite']) assert.ok(tools.includes(n), n);

  const r = await call('invite_user', { email: 'mcp@inv.local', workspaces: [{ workspace: 'producto', role: 'editor' }], send_email: false });
  assert.equal(r.isError, undefined, JSON.stringify(r));
  const text = r.content[0].text as string;
  assert.match(text, /Producto \(editor\)/);
  const url = /https?:\/\/\S+\/invite\/\S+/.exec(text)![0];
  assert.equal((await req(`/invite/${tokenOf(url)}`)).status, 200);
  const id = (await asAdmin('GET', '/api/invites')).invites.find((i: any) => i.email === 'mcp@inv.local').id;
  assert.match((await call('list_invites', {})).content[0].text, new RegExp(`#${id} mcp@inv\\.local`));
  assert.match((await call('revoke_invite', { id })).content[0].text, new RegExp(`#${id}`));
  assert.equal((await req(`/invite/${tokenOf(url)}`)).status, 410);

  const cli = (...args: string[]) =>
    new Promise<{ stdout: string; stderr: string }>((res, rej) => {
      const env = { ...process.env, MIRAGE_URL: BASE, MIRAGE_TOKEN: adminToken, MIRAGE_LANG: 'en', HOME: workDir };
      delete env.NODE_TEST_CONTEXT;
      execFile(process.execPath, [CLI, ...args], { env, cwd: workDir }, (err, stdout, stderr) => (err ? rej(Object.assign(err, { stdout, stderr })) : res({ stdout, stderr })));
    });
  const out = await cli('invite', 'cli@inv.local', '--ws', 'producto:viewer', '--ws', 'mkt:owner', '--no-email');
  const link = out.stdout.trim();
  assert.ok(link.startsWith(`${BASE}/invite/`), out.stdout + out.stderr);
  assert.match(out.stderr, /Not emailed/);
  const inv = (await asAdmin('GET', '/api/invites')).invites.find((i: any) => i.email === 'cli@inv.local');
  assert.deepEqual(inv.access.map((a: any) => `${a.workspace}:${a.role}`).sort(), ['mkt:owner', 'producto:viewer']);
  assert.match((await cli('invites')).stdout, /cli@inv\.local/);
  const renewed = (await cli('invites', 'renew', String(inv.id), '--no-email')).stdout.trim();
  assert.notEqual(renewed, link);
  assert.equal((await req(`/invite/${tokenOf(link)}`)).status, 410);
  await cli('invites', 'revoke', String(inv.id));
  assert.equal((await req(`/invite/${tokenOf(renewed)}`)).status, 410);
  await assert.rejects(cli('invite', 'x@inv.local', '--ws', 'producto'), (e: any) => /WORKSPACE:ROLE/.test(e.stderr));
  const all = await cli('invite', 'all@inv.local', '--all-ws', 'viewer', '--json', '--no-email');
  assert.equal(JSON.parse(all.stdout).invite.access.length >= 3, true);
});

test('páginas públicas y la UI del admin', async () => {
  // Panel: pestaña Correo y botón Invitar; ya no existe el formulario de «crear usuario con contraseña»
  const admin = await (await req('/admin', { cookie: adminCookie })).text();
  assert.ok(admin.includes('id="btn-invite"') && admin.includes('id="apanel-mail"') && admin.includes('id="smtp-form"'));
  assert.ok(!admin.includes('id="user-dialog"'));
  // /forgot con sesión → seguridad de la cuenta; rutas reservadas
  assert.equal((await req('/forgot', { cookie: adminCookie })).headers.get('location'), '/settings/security');
  assert.equal((await req('/invite')).status, 404);
});
