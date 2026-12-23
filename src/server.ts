import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { serve } from '@hono/node-server';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { readdir, rm, stat, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import * as db from './db.ts';
import {
  PUBLIC_URL,
  SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  newSession,
  sessionCookie,
  clearSessionCookie,
  endSession,
  sessionUser,
  sessionHash,
  newApiToken,
  bearerAuth,
  scopedUser,
  originOk,
  sha256,
  MIN_PASSWORD,
  IS_HTTPS,
} from './auth.ts';
import { clientIp, loginByIp, loginByAccount, linkByIp, forgotByIp, forgotByAccount, unzipSlots } from './ratelimit.ts';
import { THEME_SCRIPT_HASH } from './views/html.ts';
import { buildFileMap, removeSiteFiles, DeployError } from './deploy.ts';
import {
  publishSite,
  updateSite,
  releaseRedirect,
  deleteSite,
  listSiteFiles,
  visibleSites,
  canManage,
  parseExpiry,
  listSiteVersions,
  rollbackToVersion,
  sweepExpired,
  sweepTrash,
  adoptOrphans,
  trashUserSites,
  listTrashFor,
  restoreFromTrash,
  purgeFromTrash,
  siteArchive,
  siteRef,
  REF_RE,
} from './sites.ts';
import {
  listWorkspacesFor,
  getWorkspaceView,
  createWorkspace,
  updateWorkspace,
  deleteWorkspace,
  listMembersFor,
  setMemberFor,
  removeMemberFor,
} from './workspaces.ts';
import {
  listInvitesFor,
  createInviteFor,
  renewInviteFor,
  revokeInviteFor,
  inviteByToken,
  acceptInviteWith,
  requestPasswordReset,
  adminResetLink,
  resetUserByToken,
  resetPasswordWith,
  sendTestMail,
} from './invites.ts';
import { mailStatus, mailEnabled, saveSmtp } from './mail.ts';
import { TRASH_DAYS, DEFAULT_QUOTA_MB, DEFAULT_MAX_SITES } from './config.ts';
import { APP_NAME, VERSION, PORT, MAX_UPLOAD_MB } from './config.ts';
import { handleMcp } from './mcp.ts';
import { t, negotiate, isLocale, LOCALES, DEFAULT_LOCALE } from './i18n/index.ts';
import type { Locale } from './i18n/index.ts';
import { handleSite, refererRedirect, notFoundResponse, mimeFor } from './serve.ts';
import { loginPage, invitePage, inviteInvalidPage, forgotPage, resetPage, resetInvalidPage, dashboardPage, settingsPage, adminPage, statsPage, SETTINGS_SECTIONS } from './views/index.ts';
import type { SettingsSection } from './views/index.ts';
import { getStats } from './stats.ts';
import { serverStorage, saveStorageSettings } from './storage.ts';
import { health, healthAuthorized, noteSweep } from './health.ts';
import { listTags, updateTag } from './tags.ts';
import type { User, UserRow, Site, TokenScope } from './types.ts';
import { isAvatar } from './views/avatars.ts';

type Env = { Variables: { user: User | undefined; locale: Locale; viaToken: boolean; tokenScope: TokenScope | undefined } };

const PUBLIC_DIR = resolve(import.meta.dirname, '..', 'public');
const CLI_DIR = resolve(import.meta.dirname, '..', 'cli');

// ---------- bootstrap ----------
async function bootstrap(): Promise<void> {
  if (db.countUsers() === 0) {
    const email = (process.env.ADMIN_EMAIL || '').trim() || 'admin@localhost';
    let password = process.env.ADMIN_PASSWORD || '';
    const generated = !password;
    if (generated) password = randomBytes(14).toString('base64url').slice(0, 18);
    db.createUser({ email, name: 'Admin', pass_hash: await hashPassword(password), role: 'admin' });
    console.log(`[bootstrap] admin creado: ${email}`);
    if (generated) {
      const lines = [
        `${APP_NAME}: cuenta de administrador creada`,
        '',
        `  email:      ${email}`,
        `  contraseña: ${password}`,
        '',
        'Se muestra UNA sola vez. Cámbiala desde el panel',
        '(o define ADMIN_PASSWORD antes del primer arranque).',
      ];
      const w = Math.max(...lines.map((l) => l.length));
      const bar = '═'.repeat(w + 2);
      console.log(['', `╔${bar}╗`, ...lines.map((l) => `║ ${l.padEnd(w)} ║`), `╚${bar}╝`, ''].join('\n'));
    }
  }
  // Limpiar data/tmp
  for (const name of await readdir(db.TMP_DIR)) await rm(join(db.TMP_DIR, name), { recursive: true, force: true });
  db.purgeExpiredSessions();
  db.purgeExpiredApiTokens();
  db.purgeExpiredLinks();
  db.purgeOldStats();
  setInterval(() => {
    db.purgeExpiredSessions();
    db.purgeExpiredApiTokens();
    db.purgeExpiredLinks();
    db.purgeOldStats();
  }, 60 * 60 * 1000).unref();
  // Historial de estadísticas: una sola vez, antes de que los barridos registren eventos nuevos
  try {
    const n = db.backfillEvents();
    if (n) console.log(`[stats] historial reconstruido: ${n} evento(s)`);
  } catch (e) {
    console.error('[stats] no se pudo reconstruir el historial', e);
  }
  // Carpetas sin sitio vivo → papelera (nunca se borran)
  await adoptOrphans();
  // Sitios expirados → papelera; papelera con más de TRASH_DAYS → purga. Al arrancar y cada hora.
  const sweep = async () => {
    let ok = true;
    await sweepExpired().catch((e) => ((ok = false), console.error('[expiración]', e)));
    await sweepTrash().catch((e) => ((ok = false), console.error('[papelera]', e)));
    noteSweep(ok);
  };
  await sweep();
  setInterval(() => void sweep(), 60 * 60 * 1000).unref();
}

// ---------- helpers ----------
/** Error JSON traducido: `key` es una clave i18n ("err.*"); se devuelve también como `code`. */
const jsonErr = (c: Context, status: number, key: string, params?: Record<string, string | number>) =>
  c.json({ error: t(c.get('locale') ?? DEFAULT_LOCALE, key, params), code: key }, status as 400);

const LANG_COOKIE = 'lang';
/** Idioma de la petición. Token (CLI/MCP/scripts): Accept-Language > perfil > defecto.
 *  Sesión: perfil > Accept-Language > defecto. Sin sesión: cookie `lang` > Accept-Language > defecto. */
function resolveLocale(c: Context<Env>): Locale {
  const u = c.get('user');
  const header = negotiate(c.req.header('accept-language'));
  const pref = u && isLocale(u.locale) ? u.locale : null;
  if (u && c.get('viaToken')) return header ?? pref ?? DEFAULT_LOCALE;
  if (u) return pref ?? header ?? DEFAULT_LOCALE;
  const ck = getCookie(c, LANG_COOKIE);
  return (isLocale(ck) ? ck : null) ?? header ?? DEFAULT_LOCALE;
}

/** Ruta interna segura para redirigir tras el login. Rechaza espacios/controles/backslash (los navegadores
 *  quitan tabs y saltos: "/\t/evil.com" acabaría en //evil.com) y cualquier cosa que resuelva a otro origen. */
function safeNext(n: unknown): string {
  if (typeof n !== 'string' || !n.startsWith('/') || n.startsWith('//') || /[\x00-\x20\\]/.test(n)) return '/';
  try {
    const base = new URL(PUBLIC_URL);
    const u = new URL(n, base);
    return u.origin === base.origin ? u.pathname + u.search + u.hash : '/';
  } catch {
    return '/';
  }
}

async function readJson(c: Context): Promise<Record<string, unknown>> {
  try {
    const v = await c.req.json();
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    throw new DeployError('err.invalidJson', 400);
  }
}

const isAdmin = (u: User | undefined) => u?.role === 'admin';
function html(c: Context, body: string, status = 200) {
  return c.html(body, status as 200);
}

// ---------- app ----------
const app = new Hono<Env>();

// Peticiones que modifican algo (deploys, borrados…) en curso: el apagado ordenado las espera.
let inFlight = 0;
app.use('*', async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  inFlight++;
  try {
    await next();
  } finally {
    inFlight--;
  }
});

// Log mínimo
app.use('*', async (c, next) => {
  const t0 = performance.now();
  await next();
  const ms = (performance.now() - t0).toFixed(1);
  // Nunca escribir tokens en los logs: /mcp/<token>, /invite/<token>, /reset/<token>
  const path = c.req.path.replace(/^\/(mcp|invite|reset)\/([^/]{0,6})[^/]*/, '/$1/$2…');
  console.log(`${c.req.method} ${path} ${c.res.status} ${ms}ms`);
});

// Errores
app.onError((err, c) => {
  const status = err instanceof DeployError ? err.status : 500;
  if (status === 500) console.error(err);
  const key = status === 500 ? 'err.internal' : err.message;
  const params = err instanceof DeployError ? err.params : undefined;
  if (c.req.path.startsWith('/api/')) return jsonErr(c, status, key, params);
  return c.text(t(c.get('locale') ?? DEFAULT_LOCALE, key, params), status as 500);
});

// Cabeceras de seguridad para el panel (todo lo que no es /s/*). Los sitios llevan su propio CSP (sandbox).
// Ko-fi: solo su iframe (otro origen); nunca su script. blob: para los workers de fflate (zip en el navegador).
const PANEL_CSP = [
  "default-src 'self'",
  `script-src 'self' '${THEME_SCRIPT_HASH}'`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'self' https://ko-fi.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
app.use('*', async (c, next) => {
  await next();
  if (c.req.path.startsWith('/s/')) return;
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('Referrer-Policy', 'same-origin');
  c.res.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  c.res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self "https://ko-fi.com")');
  if (!c.res.headers.has('Content-Security-Policy')) c.res.headers.set('Content-Security-Policy', PANEL_CSP);
}, async (c, next) => {
  await next();
  if (IS_HTTPS) c.res.headers.set('Strict-Transport-Security', 'max-age=31536000');
});

// Estado interno para Aurora Status (src/health.ts). Va antes de la autenticación: su Bearer es el de
// AURORA_HEALTH_TOKEN, no un token de Mirage, y uno incorrecto recibe la respuesta corta, nunca 401.
app.on(['GET', 'HEAD'], '/api/aurora/health', async (c) => {
  const h = await health(healthAuthorized(c.req.header('authorization')));
  return c.json(h, h.status === 'down' ? 503 : 200, { 'Cache-Control': 'no-store' });
});

// Autenticación + CSRF
app.use('*', async (c, next) => {
  const path = c.req.path;
  if (path.startsWith('/s/') || path.startsWith('/static/')) return next();
  if (path === '/mcp' || path.startsWith('/mcp/')) {
    // MCP: solo token (header Bearer o /mcp/<token> para clientes que no permiten headers); nunca cookie
    const fromPath = path.startsWith('/mcp/') ? path.slice(5) : '';
    const auth = fromPath ? db.getApiTokenAuth(sha256(fromPath)) : bearerAuth(c) || undefined;
    c.set('user', auth ? scopedUser(auth) : undefined);
    c.set('tokenScope', auth?.scope);
    c.set('viaToken', true);
    c.set('locale', resolveLocale(c));
    return next();
  }
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
  const b = bearerAuth(c);
  if (b !== null) {
    // Se presentó Authorization
    c.set('viaToken', true);
    c.set('locale', resolveLocale(c));
    if (!b) return jsonErr(c, 401, 'err.invalidToken');
    c.set('user', scopedUser(b));
    c.set('tokenScope', b.scope);
    c.set('locale', resolveLocale(c));
    return next();
  }
  const hasCookie = !!getCookie(c, SESSION_COOKIE);
  c.set('viaToken', false);
  c.set('user', hasCookie ? sessionUser(c) : undefined);
  c.set('locale', resolveLocale(c));
  const authForm = path === '/login' || path === '/logout' || path === '/forgot' || path.startsWith('/invite/') || path.startsWith('/reset/');
  if (unsafe && (hasCookie || authForm) && !originOk(c)) {
    return path.startsWith('/api/') ? jsonErr(c, 403, 'err.badOrigin') : c.text(t(c.get('locale'), 'err.badOrigin'), 403);
  }
  return next();
});

// ---------- estáticos ----------
app.on(['GET', 'HEAD'], '/static/*', async (c) => {
  let rel: string;
  try {
    rel = decodeURIComponent(c.req.path.slice('/static/'.length));
  } catch {
    return notFoundResponse(c);
  }
  const file = resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + sep)) return notFoundResponse(c);
  let st;
  try {
    st = await stat(file);
  } catch {
    return notFoundResponse(c);
  }
  if (!st.isFile()) return notFoundResponse(c);
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  // Con ?v=<hash> (views/html.ts: asset) la URL cambia con el contenido: se puede guardar para siempre
  const headers = { 'Content-Type': mimeFor(file), ETag: etag, 'Cache-Control': c.req.query('v') ? 'public, max-age=31536000, immutable' : 'no-cache' };
  if (c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers });
  return new Response(c.req.method === 'HEAD' ? null : await readFile(file), { headers });
});

// Salud (sin auth): Railway / Docker HEALTHCHECK
app.on(['GET', 'HEAD'], '/healthz', (c) => c.json({ ok: true, version: VERSION }, 200, { 'Cache-Control': 'no-store' }));

// CLI mirage (archivo único) e instalador; /pdocs y /cli.sh quedan como alias de cuando se llamaba public-docs.
// Se sustituye la URL por defecto por la de esta instancia (si la línea no coincide, se sirve sin cambios).
const CLI_SUBST: Record<string, (src: string) => string> = {
  'mirage.mjs': (src) => src.replace(/^const DEFAULT_URL = '[^'\n]*';$/m, () => `const DEFAULT_URL = '${PUBLIC_URL.replace(/[\\']/g, '\\$&')}';`),
  'install.sh': (src) => src.replace(/^BASE_URL="\$\{MIRAGE_URL:-[^}"\n]*\}"$/m, () => `BASE_URL="\${MIRAGE_URL:-${PUBLIC_URL}}"`),
};
const cliFile = (name: string, type: string) => async (c: Context) => {
  const file = join(CLI_DIR, name);
  if (!existsSync(file)) return notFoundResponse(c);
  const src = await readFile(file, 'utf8');
  const body = CLI_SUBST[name] ? CLI_SUBST[name](src) : src;
  return c.body(body, 200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' });
};
app.on(['GET', 'HEAD'], '/mirage', cliFile('mirage.mjs', 'text/javascript'));
app.on(['GET', 'HEAD'], '/pdocs', cliFile('mirage.mjs', 'text/javascript'));
app.on(['GET', 'HEAD'], '/install.sh', cliFile('install.sh', 'text/plain'));
app.on(['GET', 'HEAD'], '/cli.sh', cliFile('install.sh', 'text/plain'));

// MCP remoto
const mcpLimit = bodyLimit({
  maxSize: Math.ceil(MAX_UPLOAD_MB * 1.4) * 1024 * 1024, // base64 infla ~33%
  onError: (c) => c.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: t(c.get('locale') ?? DEFAULT_LOCALE, 'err.requestTooLarge') } }, 413),
});
app.all('/mcp', mcpLimit, (c) => handleMcp(c, c.get('user')));
app.all('/mcp/:token', mcpLimit, (c) => handleMcp(c, c.get('user')));

// ---------- sitios publicados ----------
app.all('/s/*', (c) => handleSite(c));
app.all('/s', (c) => notFoundResponse(c));

// ---------- login / logout ----------
app.get('/login', (c) => {
  const next = safeNext(c.req.query('next'));
  if (c.get('user')) return c.redirect(next, 302);
  return html(c, loginPage({ next, locale: c.get('locale'), forgot: mailEnabled() }));
});

app.post('/login', async (c) => {
  const form = await c.req.parseBody();
  const email = typeof form.email === 'string' ? form.email.trim() : '';
  const password = typeof form.password === 'string' ? form.password : '';
  const next = safeNext(form.next);
  const ip = clientIp(c);
  const acct = email.toLowerCase();
  const wait = Math.max(loginByIp.blocked(ip), acct ? loginByAccount.blocked(acct) : 0);
  if (wait) {
    c.header('Retry-After', String(wait));
    return html(c, loginPage({ error: 'login.tooManyAttempts', next, locale: c.get('locale'), forgot: mailEnabled() }), 429);
  }
  const row = email ? db.getUserRowByEmail(email) : undefined;
  // Siempre verificamos algo para no filtrar si el email existe por tiempo
  const ok = await verifyPassword(password, row?.pass_hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$' + 'A'.repeat(86));
  if (!row || !ok) {
    loginByIp.fail(ip);
    if (acct) loginByAccount.fail(acct);
    return html(c, loginPage({ error: 'login.badCredentials', next, locale: c.get('locale'), forgot: mailEnabled() }), 401);
  }
  loginByAccount.reset(acct);
  // Solo se revela que la cuenta está desactivada a quien ya demostró conocer la contraseña
  if (row.disabled) return html(c, loginPage({ error: 'login.disabled', next, locale: c.get('locale') }), 403);
  const { token, maxAge } = newSession(row.id);
  c.header('Set-Cookie', sessionCookie(token, maxAge));
  return c.redirect(next, 303);
});

app.post('/logout', (c) => {
  endSession(c);
  c.header('Set-Cookie', clearSessionCookie());
  return c.redirect('/login', 303);
});

// ---------- invitaciones y restablecer contraseña (páginas públicas) ----------
// El token va en la ruta: sin caché y fuera de los logs (ver el log mínimo). El Referer ya no sale a otros orígenes
// (Referrer-Policy: same-origin del panel); no-referrer no sirve: el navegador mandaría `Origin: null` al enviar el
// formulario y el chequeo de CSRF lo rechazaría.
const linkHeaders = (c: Context) => {
  c.header('Cache-Control', 'no-store');
};
/** Abre una sesión nueva (cerrando la que hubiera en este navegador) y redirige. */
function signIn(c: Context, userId: number, to: string) {
  endSession(c);
  const { token, maxAge } = newSession(userId);
  c.header('Set-Cookie', sessionCookie(token, maxAge));
  return c.redirect(to, 303);
}
const tooMany = (c: Context, wait: number) => {
  c.header('Retry-After', String(wait));
  return c.text(t(c.get('locale'), 'login.tooManyAttempts'), 429);
};

app.get('/invite/:token', (c) => {
  linkHeaders(c);
  const ip = clientIp(c);
  const wait = linkByIp.blocked(ip);
  if (wait) return tooMany(c, wait);
  const { ok, invite } = inviteByToken(c.req.param('token'));
  if (!invite) linkByIp.fail(ip);
  if (!ok || !invite) return html(c, inviteInvalidPage({ locale: c.get('locale'), invite }), 410);
  return html(c, invitePage({ token: c.req.param('token'), invite, locale: c.get('locale') }));
});

app.post('/invite/:token', async (c) => {
  linkHeaders(c);
  const ip = clientIp(c);
  const wait = linkByIp.blocked(ip);
  if (wait) return tooMany(c, wait);
  const token = c.req.param('token');
  const locale = c.get('locale');
  const { ok, invite } = inviteByToken(token);
  if (!invite) linkByIp.fail(ip);
  if (!ok || !invite) return html(c, inviteInvalidPage({ locale, invite }), 410);
  const f = await c.req.parseBody();
  const name = typeof f.name === 'string' ? f.name.trim().slice(0, 100) : '';
  const password = typeof f.password === 'string' ? f.password : '';
  const again = (error: string, params?: Record<string, string | number>) =>
    html(c, invitePage({ token, invite, locale, error, errorParams: params, name }), 400);
  if (!name) return again('err.nameRequired');
  if (password.length < MIN_PASSWORD) return again('err.passwordTooShort', { min: MIN_PASSWORD });
  if (password !== f.password2) return again('err.passwordMismatch');
  let user: User;
  try {
    user = acceptInviteWith(token, name, await hashPassword(password));
  } catch (e) {
    if (e instanceof DeployError && e.message === 'err.userExists') return again('err.inviteUserExists');
    if (e instanceof DeployError) return html(c, inviteInvalidPage({ locale, invite: inviteByToken(token).invite }), 410);
    throw e;
  }
  const first = invite.role === 'admin' ? undefined : invite.access[0]?.workspace;
  return signIn(c, user.id, first ? `/?workspace=${encodeURIComponent(first)}` : '/');
});

app.get('/forgot', (c) => {
  if (c.get('user')) return c.redirect('/settings/security', 302);
  return html(c, forgotPage({ locale: c.get('locale'), enabled: mailEnabled() }));
});

app.post('/forgot', async (c) => {
  const locale = c.get('locale');
  if (!mailEnabled()) return html(c, forgotPage({ locale, enabled: false }), 503);
  const f = await c.req.parseBody();
  const email = typeof f.email === 'string' ? f.email.trim().toLowerCase().slice(0, 254) : '';
  if (!email) return html(c, forgotPage({ locale, enabled: true, error: 'err.invalidEmail' }), 400);
  const ip = clientIp(c);
  const wait = Math.max(forgotByIp.blocked(ip), forgotByAccount.blocked(email));
  if (wait) {
    c.header('Retry-After', String(wait));
    return html(c, forgotPage({ locale, enabled: true, error: 'login.tooManyAttempts' }), 429);
  }
  forgotByIp.fail(ip);
  forgotByAccount.fail(email);
  // Sin esperar al envío: la respuesta (y su tiempo) es la misma exista o no la cuenta
  void requestPasswordReset(email, locale).catch((e) => console.error('[correo]', e));
  return html(c, forgotPage({ locale, enabled: true, sent: email }));
});

app.get('/reset/:token', (c) => {
  linkHeaders(c);
  const ip = clientIp(c);
  const wait = linkByIp.blocked(ip);
  if (wait) return tooMany(c, wait);
  const row = resetUserByToken(c.req.param('token'));
  if (!row) {
    linkByIp.fail(ip);
    return html(c, resetInvalidPage({ locale: c.get('locale'), forgot: mailEnabled() }), 410);
  }
  return html(c, resetPage({ token: c.req.param('token'), email: row.email, locale: c.get('locale') }));
});

app.post('/reset/:token', async (c) => {
  linkHeaders(c);
  const ip = clientIp(c);
  const wait = linkByIp.blocked(ip);
  if (wait) return tooMany(c, wait);
  const token = c.req.param('token');
  const locale = c.get('locale');
  const row = resetUserByToken(token);
  if (!row) {
    linkByIp.fail(ip);
    return html(c, resetInvalidPage({ locale, forgot: mailEnabled() }), 410);
  }
  const f = await c.req.parseBody();
  const password = typeof f.password === 'string' ? f.password : '';
  const again = (error: string, params?: Record<string, string | number>) =>
    html(c, resetPage({ token, email: row.email, locale, error, errorParams: params }), 400);
  if (password.length < MIN_PASSWORD) return again('err.passwordTooShort', { min: MIN_PASSWORD });
  if (password !== f.password2) return again('err.passwordMismatch');
  const pass_hash = await hashPassword(password);
  let user: UserRow;
  try {
    user = resetPasswordWith(token, pass_hash);
  } catch (e) {
    if (e instanceof DeployError) return html(c, resetInvalidPage({ locale, forgot: mailEnabled() }), 410);
    throw e;
  }
  loginByAccount.reset(user.email.toLowerCase());
  return signIn(c, user.id, '/');
});

// ---------- páginas del panel ----------
function requirePage(admin = false) {
  return async (c: Context<Env>, next: Next) => {
    const u = c.get('user');
    if (!u) return c.redirect(`/login?next=${encodeURIComponent(c.req.path)}`, 302);
    if (admin && u.role !== 'admin') return c.redirect('/', 302);
    await next();
  };
}

app.get('/', requirePage(), (c) => {
  const user = c.get('user')!;
  return html(
    c,
    dashboardPage({ user, sites: visibleSites(user), workspaces: listWorkspacesFor(user), workspace: c.req.query('workspace') || null, publicUrl: PUBLIC_URL, locale: c.get('locale') }),
  );
});

// /tokens era la página de tokens + cuenta; ahora vive en /settings (las URLs viejas siguen funcionando)
app.get('/tokens', (c) => c.redirect('/settings/tokens', 301));

app.get('/settings/:section?', requirePage(), (c) => {
  const user = c.get('user')!;
  const section = (c.req.param('section') ?? 'profile') as SettingsSection;
  if (!SETTINGS_SECTIONS.includes(section)) return notFoundResponse(c);
  return html(
    c,
    settingsPage({ user, section, tokens: section === 'tokens' ? db.listApiTokens(user.id) : [], workspaces: listWorkspacesFor(user), publicUrl: PUBLIC_URL, locale: c.get('locale') }),
  );
});

app.get('/stats', requirePage(), (c) => {
  const user = c.get('user')!;
  return html(c, statsPage({ user, workspaces: listWorkspacesFor(user), workspace: c.req.query('workspace') ?? 'all', days: Number(c.req.query('days')) || 30, locale: c.get('locale') }));
});

app.get('/admin', requirePage(true), (c) => {
  const user = c.get('user')!;
  return html(
    c,
    adminPage({
      user,
      users: db.listUsers(),
      sites: db.listSites(),
      workspaces: listWorkspacesFor(user),
      invites: listInvitesFor(user),
      mail: mailStatus(),
      storage: serverStorage(),
      publicUrl: PUBLIC_URL,
      locale: c.get('locale'),
    }),
  );
});

// ---------- API ----------
const api = new Hono<Env>();

api.use('*', async (c, next) => {
  if (!c.get('user')) return jsonErr(c, 401, 'err.unauthenticated');
  await next();
});

// Un token (CLI/MCP/scripts) solo publica y gestiona sitios. Tokens, usuarios y contraseña requieren sesión:
// si un token se filtra (p.ej. la URL del conector), no puede crear más tokens ni tomar la instancia.
api.use('*', async (c, next) => {
  if (!c.get('viaToken')) return next();
  const p = c.req.path.replace(/^\/api/, '');
  if (p.startsWith('/tokens') || p.startsWith('/users') || p.startsWith('/mail') || p.startsWith('/storage') || p === '/me/password') return jsonErr(c, 403, 'err.sessionRequired');
  // Perfil (nombre, email, avatar, idioma): solo desde el panel
  if (p.startsWith('/me') && !['GET', 'HEAD'].includes(c.req.method)) return jsonErr(c, 403, 'err.sessionRequired');
  return next();
});

// Token con alcance 'publish' (p. ej. el conector de Claude): puede leer y publicar (crear/reemplazar) sus sitios,
// nada más. Lista blanca: cualquier ruta nueva queda cerrada por defecto para estos tokens.
const PUBLISH_ALLOWED = /^\/sites\/[^/]+\/deploy$/;
api.use('*', async (c, next) => {
  if (c.get('tokenScope') !== 'publish') return next();
  const p = c.req.path.replace(/^\/api/, '');
  if (['GET', 'HEAD'].includes(c.req.method) || (c.req.method === 'POST' && PUBLISH_ALLOWED.test(p))) return next();
  return jsonErr(c, 403, 'err.tokenScope');
});

function requireAdmin(c: Context<Env>): Response | null {
  return isAdmin(c.get('user')) ? null : jsonErr(c, 403, 'err.adminOnly');
}

api.get('/me', (c) => {
  const scope = c.get('tokenScope');
  const user = c.get('user')!;
  return c.json({ user, locale: c.get('locale'), usage: db.userUsage(user.id), workspaces: listWorkspacesFor(user), ...(scope ? { scope } : {}) });
});

// Perfil y preferencias del usuario (solo sesión). locale: 'es' | 'en' | null (automático: idioma del navegador).
// name libre (≤100); email exige currentPassword, formato válido y único; avatar "<id>:<color>" o null.
api.patch('/me', async (c) => {
  const user = c.get('user')!;
  const b = await readJson(c);
  const prof: { name?: string; email?: string; avatar?: string | null } = {};
  if (b.name !== undefined) {
    if (typeof b.name !== 'string') return jsonErr(c, 400, 'err.invalidField', { field: 'name' });
    prof.name = b.name.trim().slice(0, 100);
  }
  if (b.avatar !== undefined) {
    if (b.avatar !== null && !isAvatar(b.avatar)) return jsonErr(c, 400, 'err.invalidAvatar');
    prof.avatar = b.avatar;
  }
  if (b.email !== undefined) {
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) return jsonErr(c, 400, 'err.invalidEmail');
    if (email !== user.email.toLowerCase()) {
      const current = typeof b.currentPassword === 'string' ? b.currentPassword : '';
      if (!current) return jsonErr(c, 400, 'err.emailNeedsPassword');
      if (!(await verifyPassword(current, db.getUserRow(user.id)!.pass_hash))) return jsonErr(c, 400, 'err.wrongCurrentPassword');
      const other = db.getUserRowByEmail(email);
      if (other && other.id !== user.id) return jsonErr(c, 409, 'err.userExists');
      prof.email = email;
    }
  }
  try {
    db.updateProfile(user.id, prof);
  } catch {
    return jsonErr(c, 409, 'err.userExists'); // carrera con otro alta del mismo email (UNIQUE)
  }
  if ('locale' in b) {
    const l = b.locale;
    if (l !== null && !isLocale(l)) return jsonErr(c, 400, 'err.invalidLocale', { list: LOCALES.join(', ') });
    db.setUserLocale(user.id, l);
    const secure = PUBLIC_URL.startsWith('https:') ? '; Secure' : '';
    c.header('Set-Cookie', l
      ? `${LANG_COOKIE}=${l}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
      : `${LANG_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`);
  }
  return c.json({ user: db.getUser(user.id) });
});

api.post('/me/password', async (c) => {
  const user = c.get('user')!;
  const b = await readJson(c);
  const current = typeof b.current === 'string' ? b.current : '';
  const password = typeof b.password === 'string' ? b.password : '';
  if (password.length < MIN_PASSWORD) return jsonErr(c, 400, 'err.passwordTooShort', { min: MIN_PASSWORD });
  const row = db.getUserRow(user.id)!;
  if (!(await verifyPassword(current, row.pass_hash))) return jsonErr(c, 400, 'err.wrongCurrentPassword');
  db.updateUser(user.id, { pass_hash: await hashPassword(password) });
  db.deleteUserSessions(user.id, sessionHash(c));
  if (b.revokeTokens === true) db.deleteUserApiTokens(user.id);
  return c.json({ ok: true });
});

// Sitios. `:slug` es la referencia ("demo" o "equipo/demo", codificada como equipo%2Fdemo) o el nombre con
// ?workspace=equipo. GET /sites: todos los visibles; ?workspace=<ws> filtra; ?workspace=~ solo los personales.
const ref = (c: Context<Env>) => siteRef(c.req.param('slug') ?? '', c.req.query('workspace'));
api.get('/sites', (c) => c.json({ sites: visibleSites(c.get('user')!, c.req.query('workspace')) }));

api.post(
  '/sites/:slug/deploy',
  bodyLimit({
    maxSize: MAX_UPLOAD_MB * 1024 * 1024,
    onError: (c) => jsonErr(c, 413, 'err.tooLarge', { mb: MAX_UPLOAD_MB }),
  }),
  async (c) => {
    const slug = ref(c);
    if (!REF_RE.test(slug)) return jsonErr(c, 400, 'err.invalidSlug');
    const qTitle = c.req.query('title');
    const title = typeof qTitle === 'string' ? qTitle.trim().slice(0, 200) || undefined : undefined;
    const expires = parseExpiry(c.req.query('expires'));
    const filename = c.req.query('filename') || undefined;
    const existing = db.getSiteRow(slug);
    // Antes de leer el cuerpo; publishSite vuelve a comprobarlo todo (rol en el workspace, cuota…)
    if (existing && !canManage(c.get('user')!, existing)) return jsonErr(c, 409, 'err.slugOwnedByOther');

    const body = Buffer.from(await c.req.arrayBuffer());
    if (!body.length) return jsonErr(c, 400, 'err.emptyBody');
    // valida antes de tocar la DB; máx. 2 descompresiones a la vez (memoria)
    const files = await unzipSlots.run(async () => buildFileMap(body, c.req.header('content-type') || '', filename));
    const tags = c.req.queries('tags')?.join(',');
    const note = c.req.query('note');
    const { site, url, created } = await publishSite(c.get('user')!, slug, files, { title, expires, tags, note });
    return c.json({ site, url }, created ? 201 : 200);
  },
);

api.patch('/sites/:slug', async (c) =>
  c.json({ site: await updateSite(c.get('user')!, ref(c), await readJson(c)) }),
);

// Etiquetas de un espacio (?workspace=<ws>|personal o ?site=<ref>): nombre, color y cuántos sitios la llevan.
// PATCH cambia el color o renombra (fusiona si el nombre nuevo ya existe) en todo el espacio; editor o más.
api.get('/tags', (c) => c.json({ tags: listTags(c.get('user')!, { workspace: c.req.query('workspace'), site: c.req.query('site') }) }));
api.patch('/tags', async (c) => c.json({ tag: updateTag(c.get('user')!, await readJson(c)) }));

// Liberar un slug anterior (deja de redirigir y otro sitio puede usarlo)
api.delete('/sites/:slug/redirects/:old', (c) =>
  c.json({ site: releaseRedirect(c.get('user')!, ref(c), c.req.param('old')) }),
);

api.delete('/sites/:slug', async (c) => {
  const { trashDays } = await deleteSite(c.get('user')!, ref(c));
  return c.json({ ok: true, trash_days: trashDays });
});

api.get('/sites/:slug/files', async (c) =>
  c.json({ files: await listSiteFiles(c.get('user')!, ref(c)) }),
);

api.get('/sites/:slug/versions', (c) =>
  c.json({ versions: listSiteVersions(c.get('user')!, ref(c)) }),
);

api.post('/sites/:slug/rollback/:n', async (c) =>
  c.json({ site: await rollbackToVersion(c.get('user')!, ref(c), Number(c.req.param('n'))) }),
);

// Descarga (.zip en streaming) del contenido actual o de la versión ?v=n
api.get('/sites/:slug/download', (c) => {
  const vq = c.req.query('v');
  const v = vq === undefined || vq === '' ? undefined : Number(vq);
  const { stream, filename } = siteArchive(c.get('user')!, ref(c), v);
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

// Workspaces. Ver: cualquier miembro (admin: todos). Crear, renombrar, límites, borrar y miembros: solo admin.
api.get('/workspaces', (c) => c.json({ workspaces: listWorkspacesFor(c.get('user')!) }));
api.post('/workspaces', async (c) => c.json({ workspace: createWorkspace(c.get('user')!, await readJson(c)) }, 201));
api.get('/workspaces/:ws', (c) => c.json({ workspace: getWorkspaceView(c.get('user')!, c.req.param('ws')), members: listMembersFor(c.get('user')!, c.req.param('ws')) }));
api.patch('/workspaces/:ws', async (c) => c.json({ workspace: await updateWorkspace(c.get('user')!, c.req.param('ws'), await readJson(c)) }));
api.delete('/workspaces/:ws', async (c) => {
  const { trashed } = await deleteWorkspace(c.get('user')!, c.req.param('ws'));
  return c.json({ ok: true, trashed, trash_days: TRASH_DAYS });
});
api.get('/workspaces/:ws/members', (c) => c.json({ members: listMembersFor(c.get('user')!, c.req.param('ws')) }));
api.put('/workspaces/:ws/members', async (c) => c.json({ members: setMemberFor(c.get('user')!, c.req.param('ws'), await readJson(c)) }));
api.delete('/workspaces/:ws/members/:id', (c) =>
  c.json({ members: removeMemberFor(c.get('user')!, c.req.param('ws'), { user_id: Number(c.req.param('id')) }) }),
);

// Papelera (propia; admin: toda)
api.get('/stats', async (c) => {
  const q = c.req.query();
  return c.json(await getStats(c.get('user')!, { workspace: q.workspace, site: q.site, days: Number(q.days) || undefined, tz: q.tz === undefined ? undefined : Number(q.tz) }));
});

api.get('/trash', (c) => c.json({ trash: listTrashFor(c.get('user')!), days: TRASH_DAYS }));
api.post('/trash/:id/restore', async (c) => {
  const b = c.req.header('content-type')?.includes('json') ? await readJson(c) : {};
  let site: Site;
  try {
    site = await restoreFromTrash(c.get('user')!, Number(c.req.param('id')), b);
  } catch (e) {
    // Slug original ocupado: 409 con una pista para restaurar con otro slug ({ slug: 'nuevo' })
    if (e instanceof DeployError && e.message === 'err.slugTaken') {
      const l = c.get('locale');
      return c.json({ error: t(l, 'err.slugTaken'), code: 'err.slugTaken', hint: t(l, 'err.restoreSlugHint', e.params), slug: e.params?.slug }, 409);
    }
    throw e;
  }
  return c.json({ site, url: `${PUBLIC_URL}/s/${site.slug}/` });
});
api.delete('/trash/:id', async (c) => {
  await purgeFromTrash(c.get('user')!, Number(c.req.param('id')));
  return c.json({ ok: true });
});

// Tokens
/** Caducidades de token aceptadas (segundos; 0 = nunca). */
const TOKEN_EXPIRY: Record<string, number> = { '30d': 30 * 86400, '90d': 90 * 86400, '1y': 365 * 86400, never: 0 };

api.get('/tokens', (c) => c.json({ tokens: db.listApiTokens(c.get('user')!.id) }));

api.post('/tokens', async (c) => {
  const user = c.get('user')!;
  const b = await readJson(c);
  const name = (typeof b.name === 'string' ? b.name.trim() : '').slice(0, 100) || 'token';
  // Por defecto 'full' y sin caducidad (compatibilidad con CLI y scripts); el panel preselecciona 'publish'.
  const scope = b.scope === undefined ? 'full' : b.scope;
  if (scope !== 'full' && scope !== 'publish') return jsonErr(c, 400, 'err.invalidField', { field: 'scope' });
  const expires = b.expires === undefined || b.expires === null ? 'never' : b.expires;
  if (typeof expires !== 'string' || !Object.hasOwn(TOKEN_EXPIRY, expires))
    return jsonErr(c, 400, 'err.invalidTokenExpires', { list: Object.keys(TOKEN_EXPIRY).join(', ') });
  const token = newApiToken(user.id, name, scope, db.isoIn(TOKEN_EXPIRY[expires]));
  return c.json({ token, tokens: db.listApiTokens(user.id) }, 201);
});

api.delete('/tokens/:id', (c) => {
  const user = c.get('user')!;
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || !db.deleteApiToken(id, user.id)) return jsonErr(c, 404, 'err.tokenNotFound');
  return c.json({ ok: true, tokens: db.listApiTokens(user.id) });
});

// Usuarios (admin)
api.get('/users', (c) => {
  const deny = requireAdmin(c);
  if (deny) return deny;
  // Uso y límites de cada usuario + total de la instancia
  const usage = db.usageByUser();
  const users = db.listUsers().map((u) => ({ ...u, usage: usage.get(u.id) }));
  const total = { bytes: 0, sites: 0 };
  for (const u of usage.values()) (total.bytes += u.bytes), (total.sites += u.sites);
  return c.json({ users, total, defaults: { quota_mb: DEFAULT_QUOTA_MB || null, max_sites: DEFAULT_MAX_SITES || null } });
});

api.post('/users', async (c) => {
  const deny = requireAdmin(c);
  if (deny) return deny;
  const b = await readJson(c);
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 100) : '';
  const password = typeof b.password === 'string' ? b.password : '';
  const role = b.role === 'admin' ? 'admin' : b.role === undefined || b.role === 'user' ? 'user' : null;
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return jsonErr(c, 400, 'err.invalidEmail');
  if (password.length < MIN_PASSWORD) return jsonErr(c, 400, 'err.passwordTooShort', { min: MIN_PASSWORD });
  if (!role) return jsonErr(c, 400, 'err.invalidField', { field: 'role' });
  if (db.getUserRowByEmail(email)) return jsonErr(c, 409, 'err.userExists');
  const user = db.createUser({ email, name, pass_hash: await hashPassword(password), role });
  return c.json({ user, users: db.listUsers() }, 201);
});

api.patch('/users/:id', async (c) => {
  const deny = requireAdmin(c);
  if (deny) return deny;
  const me = c.get('user')!;
  const id = Number(c.req.param('id'));
  const target = Number.isInteger(id) ? db.getUser(id) : undefined;
  if (!target) return jsonErr(c, 404, 'err.userNotFound');
  const b = await readJson(c);
  const f: { name?: string; role?: 'admin' | 'user'; pass_hash?: string } = {};
  if (b.name !== undefined) {
    if (typeof b.name !== 'string') return jsonErr(c, 400, 'err.invalidField', { field: 'name' });
    f.name = b.name.trim().slice(0, 100);
  }
  if (b.role !== undefined) {
    if (b.role !== 'admin' && b.role !== 'user') return jsonErr(c, 400, 'err.invalidField', { field: 'role' });
    if (target.role === 'admin' && b.role === 'user') {
      if (target.id === me.id) return jsonErr(c, 400, 'err.cantDemoteSelf');
      if (!target.disabled && db.countActiveAdmins() <= 1) return jsonErr(c, 400, 'err.lastAdmin');
    }
    f.role = b.role;
  }
  // Desactivar: no puede entrar, sus sesiones se cierran y sus tokens dejan de valer; sus sitios siguen en línea.
  let disabled: boolean | undefined;
  if (b.disabled !== undefined) {
    if (typeof b.disabled !== 'boolean') return jsonErr(c, 400, 'err.invalidField', { field: 'disabled' });
    if (b.disabled && !target.disabled) {
      if (target.id === me.id) return jsonErr(c, 400, 'err.cantDisableSelf');
      if (target.role === 'admin' && db.countActiveAdmins() <= 1) return jsonErr(c, 400, 'err.lastAdmin');
    }
    disabled = b.disabled;
  }
  if (b.password !== undefined && b.password !== '') {
    if (typeof b.password !== 'string' || b.password.length < MIN_PASSWORD)
      return jsonErr(c, 400, 'err.passwordTooShort', { min: MIN_PASSWORD });
    f.pass_hash = await hashPassword(b.password);
  }
  // Cuota y máximo de sitios (null = los de la instancia; 0 = ilimitado)
  const limits: { quota_mb?: number | null; max_sites?: number | null } = {};
  for (const k of ['quota_mb', 'max_sites'] as const) {
    if (b[k] === undefined) continue;
    const v = b[k];
    if (v !== null && (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1_000_000_000))
      return jsonErr(c, 400, 'err.invalidField', { field: k });
    limits[k] = v as number | null;
  }
  db.setUserLimits(id, limits);
  db.updateUser(id, f);
  if (f.pass_hash) db.deleteUserSessions(id, id === me.id ? sessionHash(c) : undefined);
  if (disabled !== undefined) {
    db.setUserDisabled(id, disabled);
    if (disabled) db.deleteUserSessions(id);
  }
  return c.json({ user: db.getUser(id), users: db.listUsers() });
});

api.delete('/users/:id', async (c) => {
  const deny = requireAdmin(c);
  if (deny) return deny;
  const me = c.get('user')!;
  const id = Number(c.req.param('id'));
  const target = Number.isInteger(id) ? db.getUser(id) : undefined;
  if (!target) return jsonErr(c, 404, 'err.userNotFound');
  if (target.id === me.id) return jsonErr(c, 400, 'err.cantDeleteSelf');
  if (target.role === 'admin' && !target.disabled && db.countActiveAdmins() <= 1) return jsonErr(c, 400, 'err.lastAdmin');
  await trashUserSites(id, me.id); // a la papelera (a nombre del admin) para que la cascada no los borre
  const slugs = db.listSiteSlugsByOwner(id);
  db.deleteUser(id); // cascada: sesiones, tokens, sitios
  for (const s of slugs) await removeSiteFiles(s);
  return c.json({ ok: true, users: db.listUsers() });
});

// Restablecer contraseña de otro usuario: enlace para copiar y, si hay correo, enviado (solo sesión: está bajo /users)
api.post('/users/:id/reset-link', async (c) => {
  const b = c.req.header('content-type')?.includes('json') ? await readJson(c) : {};
  return c.json(await adminResetLink(c.get('user')!, Number(c.req.param('id')), b, c.get('locale')));
});

// Invitaciones (admin). Con token (CLI/MCP) se puede invitar a workspaces, pero no crear administradores:
// una invitación de admin con un token filtrado daría una cuenta propia que sobrevive a revocar el token.
api.get('/invites', (c) => c.json({ invites: listInvitesFor(c.get('user')!), mail: { enabled: mailEnabled() } }));
api.post('/invites', async (c) => {
  const b = await readJson(c);
  if (b.admin === true && c.get('viaToken')) return jsonErr(c, 403, 'err.sessionRequired');
  const r = await createInviteFor(c.get('user')!, b, c.get('locale'));
  return c.json(r, r.existing ? 200 : 201);
});
api.post('/invites/:id/renew', async (c) => {
  const b = c.req.header('content-type')?.includes('json') ? await readJson(c) : {};
  return c.json(await renewInviteFor(c.get('user')!, Number(c.req.param('id')), b, c.get('locale')));
});
api.delete('/invites/:id', (c) => {
  revokeInviteFor(c.get('user')!, Number(c.req.param('id')));
  return c.json({ ok: true });
});

// Correo (admin, solo sesión): estado, SMTP y correo de prueba. La contraseña SMTP nunca sale.
// Tope de almacenamiento del servidor: solo admin y solo con sesión (un token filtrado no puede quitar el límite)
api.get('/storage', (c) => {
  const deny = requireAdmin(c);
  return deny ?? c.json({ storage: serverStorage() });
});
api.put('/storage', async (c) => {
  const deny = requireAdmin(c);
  return deny ?? c.json({ storage: saveStorageSettings(await readJson(c)) });
});

api.get('/mail', (c) => {
  const deny = requireAdmin(c);
  return deny ?? c.json({ mail: mailStatus() });
});
api.put('/mail', async (c) => {
  const deny = requireAdmin(c);
  return deny ?? c.json({ mail: saveSmtp(await readJson(c)) });
});
api.post('/mail/test', async (c) => {
  await sendTestMail(c.get('user')!, c.get('locale'));
  return c.json({ ok: true, to: c.get('user')!.email });
});

api.all('*', (c) => jsonErr(c, 404, 'err.notFound'));

app.route('/api', api);

// ---------- fallback ----------
const RESERVED = ['/api', '/static', '/login', '/logout', '/invite', '/reset', '/forgot', '/tokens', '/settings', '/stats', '/admin', '/s', '/cli.sh', '/mcp', '/mirage', '/pdocs', '/install.sh', '/healthz'];
app.notFound((c) => {
  const path = c.req.path;
  const method = c.req.method;
  const reserved = path === '/' || RESERVED.some((p) => path === p || path.startsWith(p + '/'));
  if ((method === 'GET' || method === 'HEAD') && !reserved) {
    const r = refererRedirect(c);
    if (r) return r;
  }
  return notFoundResponse(c);
});

// ---------- arranque ----------
await bootstrap();
const server = serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`${APP_NAME} v${VERSION} escuchando en :${info.port} (DATA_DIR=${db.DATA_DIR}, PUBLIC_URL=${PUBLIC_URL})`);
});

// ---------- apagado ordenado ----------
// SIGTERM (docker stop) / SIGINT: deja de aceptar conexiones, espera hasta 10 s a que terminen las peticiones que
// modifican algo (deploys a medio escribir, borrados…), cierra la base de datos y sale con 0. Una segunda señal fuerza.
const SHUTDOWN_GRACE_MS = 10_000;
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) {
    console.log(`[apagado] ${signal} otra vez: salida inmediata`);
    process.exit(1);
  }
  stopping = true;
  console.log(`[apagado] ${signal}: no se aceptan conexiones nuevas; esperando ${inFlight} petición(es) en curso`);
  server.close();
  (server as unknown as { closeIdleConnections?: () => void }).closeIdleConnections?.();
  const deadline = Date.now() + SHUTDOWN_GRACE_MS;
  while (inFlight > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  if (inFlight > 0) console.warn(`[apagado] tiempo agotado con ${inFlight} petición(es) en curso`);
  try {
    db.db.close();
  } catch (e) {
    console.error('[apagado] al cerrar la base de datos:', e);
  }
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
