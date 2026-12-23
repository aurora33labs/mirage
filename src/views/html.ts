import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { User, Workspace } from '../types.ts';
import { APP_NAME, VERSION, SUPPORT_URL, SHOW_SUPPORT, KOFI_EMBED_URL } from '../config.ts';
import { logoSvg, FAVICON } from './brand.ts';
import { icon, ICON_PATHS } from './icons.ts';
import { avatarSvg, avatarCss, AVATARS_CLIENT, AVATAR_COLOR_IDS } from './avatars.ts';
import { wsIconHtml, WS_ICON_IDS, WS_ICONS_CLIENT } from './wsicons.ts';
import { t, clientMessages, LOCALE_NAMES } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';

/** Escapa texto para insertarlo en HTML (contenido y atributos). */
export function esc(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Serializa datos para <script type="application/json"> sin permitir cerrar la etiqueta. */
export function jsonScript(data: unknown, id = 'data'): string {
  const json = JSON.stringify(data ?? null)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<script type="application/json" id="${esc(id)}">${json}</script>`;
}

export type LayoutOpts = {
  /** Identificador de página: se pone en <body data-page>. */
  page: string;
  user?: User;
  /** Datos para app.js (se embeben como JSON en #data). */
  data?: unknown;
  /** Scripts extra (rutas absolutas) que se cargan antes de app.js. */
  scripts?: string[];
  /** Si false, no se muestra la barra lateral (páginas sin sesión). */
  nav?: boolean;
  /** Idioma de la página (<html lang>, textos y mensajes de app.js). */
  locale: Locale;
  /** Workspaces visibles para el usuario (lista «Espacios» de la barra lateral). */
  workspaces?: Workspace[];
  /** Espacio actual (solo en el dashboard): null = Personal; undefined = la página no depende del espacio. */
  space?: string | null;
  /** Subsección de /settings (marca «Conectar» o «Configuración» en la barra lateral). */
  section?: string;
};

/** Rol efectivo en un workspace: el mío o, para un admin que no es miembro, "admin". */
export const wsRole = (user: User, w: Pick<Workspace, 'role'>): string => w.role ?? (user.role === 'admin' ? 'admin' : 'viewer');

/** Dashboard de un espacio ('' = Personal), opcionalmente con una vista (filtro). Mismo formato que app.js: dashHref. */
export function dashHref(slug: string, filter = ''): string {
  const p = new URLSearchParams();
  if (slug) p.set('workspace', slug);
  if (filter) p.set('filter', filter);
  const q = p.toString();
  return q ? `/?${q}` : '/';
}

/** Vistas rápidas de la barra lateral (filtros del dashboard del espacio actual). */
const SIDEBAR_VIEWS: [string, string][] = [
  ['soon', 'clock'],
  ['password', 'lock'],
  ['trash', 'trash'],
];

/** Aplica el tema guardado antes del primer pintado (evita el parpadeo). */
const THEME_JS = `try{var t=localStorage.getItem('mirage.theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}`;
const THEME_SCRIPT = `<script>${THEME_JS}</script>`;
/** Hash CSP del único script inline del panel (ver PANEL_CSP en server.ts). */
export const THEME_SCRIPT_HASH = `sha256-${createHash('sha256').update(THEME_JS).digest('base64')}`;

// ---------- estáticos versionados ----------
// Cloudflare (y el navegador) guardan /static/* varias horas aunque el servidor diga no-cache: con la misma URL, tras
// un despliegue se seguía usando el app.js anterior. Cada URL lleva ?v=<hash del contenido>, así cambia en cuanto
// cambia el archivo, y esas URLs se pueden guardar para siempre (server.ts: immutable).
const PUBLIC_DIR = resolve(import.meta.dirname, '..', '..', 'public');
const assetVersions = new Map<string, string>();
export function asset(path: string): string {
  let v = assetVersions.get(path);
  if (v === undefined) {
    try {
      v = createHash('sha256').update(readFileSync(join(PUBLIC_DIR, path.slice('/static/'.length)))).digest('base64url').slice(0, 12);
    } catch {
      v = VERSION;
    }
    assetVersions.set(path, v);
  }
  return `${path}?v=${v}`;
}

function navLink(href: string, label: string, ic: string, active: boolean): string {
  return `<a class="nav-item" href="${esc(href)}"${active ? ' aria-current="page"' : ''}>${icon(ic)}<span class="nav-text">${esc(label)}</span></a>`;
}

/** Diálogo crear / editar workspace (solo admin; app.js: openWsForm). Incluye el selector de icono y color. */
function workspaceDialog(locale: Locale): string {
  const T = (k: string) => esc(t(locale, k));
  const figures = WS_ICON_IDS.map(
    (id) => `<label class="av-opt ws-opt" title="${T(`wsIcon.${id}`)}"><input type="radio" name="wsicon" value="${id}" aria-label="${T(`wsIcon.${id}`)}">${wsIconHtml({ slug: '', icon: `${id}:violet` }, 36)}</label>`,
  ).join('');
  const swatches = AVATAR_COLOR_IDS.map(
    (c) => `<label class="av-swatch" title="${T(`avatarColor.${c}`)}"><input type="radio" name="wscolor" value="${c}" aria-label="${T(`avatarColor.${c}`)}"><span class="av" data-avc="${c}" aria-hidden="true"></span></label>`,
  ).join('');
  return `<dialog id="ws-dialog" class="dialog dialog-md" aria-labelledby="ws-dialog-title">
  <form id="ws-form" class="dialog-form" novalidate>
    <div class="dialog-head">
      <div class="ws-dialog-head min0"><span id="ws-preview" aria-hidden="true"></span><div class="min0"><h2 class="dialog-title" id="ws-dialog-title">${T('ui.ws.form.titleNew')}</h2><p class="dialog-desc" id="ws-dialog-desc">${T('ui.ws.form.desc')}</p></div></div>
      <button type="button" class="btn btn-ghost btn-icon" data-close aria-label="${T('common.close')}">${icon('x')}</button>
    </div>
    <div class="dialog-body stack">
      <label class="field"><span>${T('ui.ws.form.name')}</span><input type="text" name="name" required maxlength="100" autocomplete="off"></label>
      <label class="field"><span>${T('ui.ws.form.slug')}</span>
        <span class="input-prefix"><span class="mono" aria-hidden="true">/s/</span><input type="text" name="slug" required maxlength="63" pattern="[a-z0-9][a-z0-9\\-]{0,62}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="ws-slug-hint"></span>
        <small class="hint" id="ws-slug-hint">${T('ui.ws.form.slugHint')}</small>
      </label>
      <p class="note" id="ws-rename-warn" hidden>${T('ui.ws.form.renameWarn')}</p>
      <fieldset class="field"><legend>${T('ui.ws.form.icon')}</legend><div class="av-grid ws-grid">${figures}</div></fieldset>
      <fieldset class="field"><legend>${T('ui.ws.form.color')}</legend><div class="av-swatches">${swatches}</div></fieldset>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn" data-close>${T('common.cancel')}</button>
      <button type="submit" class="btn btn-primary" id="ws-submit">${T('ui.ws.form.create')}</button>
    </div>
  </form>
</dialog>`;
}

/** Barra lateral: «Nuevo sitio» arriba; Espacios (Personal + workspaces) y Vistas del espacio actual en el centro
 *  (con scroll); Conectar / Administración / Configuración y la cuenta abajo.
 *  `space`: null = Personal, "<ws>" = un workspace, "" = workspace desconocido, undefined = página sin espacio
 *  (app.js usa entonces el último espacio visitado para los enlaces de «Nuevo sitio», búsqueda y vistas). */
function sidebar(user: User, page: string, locale: Locale, workspaces: Workspace[] = [], space?: string | null, section?: string): string {
  const T = (k: string, p?: Record<string, string | number>) => esc(t(locale, k, p));
  const roleLabel = t(locale, user.role === 'admin' ? 'ui.role.admin' : 'ui.role.user');
  const admin = user.role === 'admin';
  const onDash = page === 'dashboard';
  const cur = onDash && space !== '' ? (space ?? '') : null; // slug del espacio actual ('' = Personal); null = no se sabe aquí
  const here = cur ?? '';
  const curAttr = (slug: string) => (cur === slug ? ' aria-current="page"' : '');
  const spaceRow = (slug: string, name: string, ic: string, count: string, title: string, more: string) =>
    `<li class="space-item"><a class="nav-item space-link" href="${esc(dashHref(slug))}" data-space="${esc(slug)}"${title ? ` title="${esc(title)}"` : ''}${curAttr(slug)}>${ic}<span class="nav-text">${esc(name)}</span><span class="nav-count"${slug ? '' : ' id="count-personal"'}>${count}</span></a>${more}</li>`;
  const spaces = [
    spaceRow('', t(locale, 'ui.ws.personal'), avatarSvg(user, 20), '', '', ''),
    ...workspaces.map((w) => {
      const role = t(locale, `ui.ws.role.${wsRole(user, w)}`);
      const more = `<button type="button" class="btn btn-ghost btn-icon space-more" data-ws="${esc(w.slug)}" aria-haspopup="menu" aria-expanded="false" aria-label="${T('nav.spaceMenu', { name: w.name })}">${icon('more')}</button>`;
      return spaceRow(w.slug, w.name, wsIconHtml(w, 20), w.sites ? String(w.sites) : '', `${w.name} · ${role}`, more);
    }),
    admin ? `<li><button type="button" class="nav-item nav-add" id="sb-new-ws">${icon('plus')}<span class="nav-text">${T('ws.new')}</span></button></li>` : '',
  ].join('');
  const views = SIDEBAR_VIEWS.map(
    ([v, ic]) => `<li${v === 'trash' ? ' data-needs="owner"' : ''}><a class="nav-item" href="${esc(dashHref(here, v))}" data-view="${v}">${icon(ic)}<span class="nav-text">${T(`ui.filter.${v}`)}</span><span class="nav-count" data-count="${v}"></span></a></li>`,
  ).join('');
  const newSite = T('sites.new');
  return `<aside class="sidebar" id="sidebar" aria-label="${T('nav.label')}" data-space="${esc(cur === null ? '' : cur || '~')}">
  <div class="sb-head">
    <a class="brand" href="/">${logoSvg(20)}<span>${esc(APP_NAME)}</span></a>
    <div class="sb-head-actions">
      <a class="btn btn-ghost btn-icon js-search" href="${esc(dashHref(here))}#search" aria-label="${T('nav.search')}" title="${T('nav.search')} (/)" aria-keyshortcuts="/">${icon('search')}</a>
      <button type="button" class="btn btn-ghost btn-icon sb-close" id="nav-close" aria-label="${T('nav.close')}">${icon('x')}</button>
    </div>
  </div>
  <div class="sb-cta"><a class="btn btn-primary sb-new js-new-site" href="${esc(dashHref(here))}#new" aria-keyshortcuts="n">${icon('plus')}<span>${newSite}</span></a></div>
  <div class="sb-scroll">
    <nav class="sb-section" aria-labelledby="sb-spaces-h">
      <h2 class="sb-label" id="sb-spaces-h">${T('nav.spaces')}</h2>
      <ul class="sb-list">${spaces}</ul>
    </nav>
    <nav class="sb-section" aria-labelledby="sb-views-h">
      <h2 class="sb-label" id="sb-views-h">${T('nav.views')}</h2>
      <ul class="sb-list">${views}</ul>
    </nav>
  </div>
  <nav class="sb-nav sb-tools" aria-label="${T('nav.more')}">
    ${navLink('/stats', t(locale, 'nav.stats'), 'chart', page === 'stats')}
    ${navLink('/settings/connect', t(locale, 'nav.connect'), 'terminal', page === 'settings' && section === 'connect')}
    ${admin ? navLink('/admin', t(locale, 'nav.admin'), 'shield', page === 'admin') : ''}
    ${navLink('/settings', t(locale, 'nav.settings'), 'settings', page === 'settings' && section !== 'connect')}
  </nav>
  <div class="sb-foot">
    ${supportButton(locale)}
    <button type="button" class="account" id="account-btn" aria-label="${T('nav.account', { email: user.email })}"
      data-email="${esc(user.email)}" data-role="${esc(roleLabel)}" data-version="${esc(VERSION)}" data-app="${esc(APP_NAME)}">
      ${avatarSvg(user, 28)}
      <span class="account-text"><span class="account-email">${esc(user.email)}</span><span class="account-role">${esc(roleLabel)}</span></span>
      ${icon('chevronsUpDown')}
    </button>
    <form method="post" action="/logout" id="logout-form" hidden></form>
  </div>
</aside>
<div class="sb-backdrop" id="sb-backdrop" hidden></div>
${jsonScript(workspaces.map((w) => ({ slug: w.slug, name: w.name, icon: w.icon ?? null, role: wsRole(user, w) })), 'spaces')}
${admin ? workspaceDialog(locale) : ''}`;
}

/** Botón de apoyo (Ko-fi) sobre el menú de cuenta. Con Ko-fi abre su panel en un iframe de su
 *  propio origen: nunca cargamos su script en el panel (compartiría origen con la sesión). */
function supportButton(locale: Locale): string {
  if (!SHOW_SUPPORT) return '';
  const label = `${icon('coffee')}<span>${esc(t(locale, 'support.button'))}</span>`;
  if (!KOFI_EMBED_URL) return `<a class="support-btn" href="${esc(SUPPORT_URL)}" target="_blank" rel="noopener">${label}</a>`;
  return `<button type="button" class="support-btn" id="support-btn" aria-haspopup="dialog" aria-controls="support-dialog">${label}</button>
    <dialog id="support-dialog" class="dialog support-dialog" aria-labelledby="support-title">
      <div class="support-head">
        <h2 id="support-title" class="dialog-title">${esc(t(locale, 'support.title', { app: APP_NAME }))}</h2>
        <button type="button" class="btn btn-ghost btn-icon" data-close aria-label="${esc(t(locale, 'common.close'))}">${icon('x')}</button>
      </div>
      <iframe id="support-frame" title="Ko-fi" data-src="${esc(KOFI_EMBED_URL)}" src="about:blank"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" allow="payment" referrerpolicy="strict-origin-when-cross-origin"></iframe>
      <p class="support-foot">${esc(t(locale, 'support.fallback'))} <a href="${esc(SUPPORT_URL)}" target="_blank" rel="noopener">${esc(t(locale, 'support.openKofi'))}</a></p>
    </dialog>`;
}

function topbar(locale: Locale): string {
  return `<header class="topbar">
  <button type="button" class="btn btn-ghost btn-icon" id="nav-toggle" aria-controls="sidebar" aria-expanded="false" aria-label="${esc(t(locale, 'nav.open'))}">${icon('menu')}</button>
  <a class="brand" href="/">${logoSvg(20)}<span>${esc(APP_NAME)}</span></a>
  <a class="btn btn-primary btn-icon topbar-new js-new-site" href="/#new" aria-label="${esc(t(locale, 'sites.new'))}" title="${esc(t(locale, 'sites.new'))}">${icon('plus')}</a>
</header>`;
}

/** Diálogo de confirmación genérico (app.js: confirmDialog). Opcionalmente pide escribir un texto. */
function confirmDialog(locale: Locale): string {
  return `<dialog id="confirm-dialog" class="dialog dialog-sm" role="alertdialog" aria-labelledby="confirm-title" aria-describedby="confirm-desc">
  <form method="dialog" class="dialog-form">
    <div class="dialog-body">
      <h2 class="dialog-title" id="confirm-title"></h2>
      <p class="dialog-desc" id="confirm-desc"></p>
      <label class="field" id="confirm-type-field" hidden>
        <span id="confirm-type-label"></span>
        <input type="text" id="confirm-type-input" autocomplete="off" spellcheck="false" autocapitalize="off">
      </label>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn" data-close>${esc(t(locale, 'common.cancel'))}</button>
      <button type="submit" class="btn btn-primary" value="ok" id="confirm-ok">${esc(t(locale, 'common.ok'))}</button>
    </div>
  </form>
</dialog>`;
}

/** Diálogo genérico con un campo (app.js: promptDialog). */
function promptDialog(locale: Locale): string {
  return `<dialog id="prompt-dialog" class="dialog dialog-sm" aria-labelledby="prompt-title">
  <form method="dialog" class="dialog-form">
    <div class="dialog-body">
      <h2 class="dialog-title" id="prompt-title"></h2>
      <p class="dialog-desc" id="prompt-desc"></p>
      <label class="field"><span id="prompt-label"></span><input id="prompt-input" required></label>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn" data-close>${esc(t(locale, 'common.cancel'))}</button>
      <button type="submit" class="btn btn-primary" value="ok" id="prompt-ok">${esc(t(locale, 'common.ok'))}</button>
    </div>
  </form>
</dialog>`;
}

export function layout(title: string, body: string, opts: LayoutOpts): string {
  const locale = opts.locale;
  const shell = opts.nav !== false && !!opts.user;
  const scripts = [...(opts.scripts ?? []), '/static/app.js']
    .map((src) => `<script src="${esc(asset(src))}" defer></script>`)
    .join('\n');
  const content = shell && opts.user
    ? `<a class="skip-link" href="#main">${esc(t(locale, 'nav.skip'))}</a>
<div class="app">
${sidebar(opts.user, opts.page, locale, opts.workspaces, opts.space, opts.section)}
<div class="app-main">
${topbar(locale)}
<main class="content" id="main" tabindex="-1">
${body}
</main>
</div>
</div>
${confirmDialog(locale)}
${promptDialog(locale)}`
    : `<main class="auth" id="main">
${body}
</main>`;
  return `<!doctype html>
<html lang="${esc(locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
${THEME_SCRIPT}
<title>${esc(title)} · ${esc(APP_NAME)}</title>
<link rel="stylesheet" href="${esc(asset('/static/app.css'))}">
${shell ? `<style id="avatar-css">${avatarCss()}</style>` : ''}
<link rel="icon" href="${FAVICON}">
${scripts}
</head>
<body data-page="${esc(opts.page)}">
${content}
<div class="toasts" id="toasts" aria-live="polite"></div>
${jsonScript(ICON_PATHS, 'icons')}
${shell ? jsonScript(AVATARS_CLIENT, 'avatars') : ''}
${shell ? jsonScript(WS_ICONS_CLIENT, 'wsicons') : ''}
${jsonScript({ locale, pref: opts.user ? opts.user.locale ?? null : null, names: LOCALE_NAMES, messages: clientMessages(locale) }, 'i18n')}
${opts.data !== undefined ? jsonScript(opts.data) : ''}
</body>
</html>`;
}
