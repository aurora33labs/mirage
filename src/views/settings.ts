import type { User, ApiToken, Workspace } from '../types.ts';
import { t, LOCALE_NAMES } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { esc, layout } from './html.ts';
import { icon } from './icons.ts';
import { pageHead, connectTabs } from './parts.ts';
import { AVATARS, AVATAR_COLOR_IDS, avatarSvg, resolveAvatar } from './avatars.ts';

function tokenDialog(locale: Locale, publicUrl: string): string {
  const T = (k: string) => esc(t(locale, k));
  const codeCopy = `<button type="button" class="btn btn-ghost btn-icon btn-xs code-copy" aria-label="${T('common.copy')}" title="${T('common.copy')}">${icon('copy')}</button>`;
  return `<dialog id="token-dialog" class="dialog dialog-md" aria-labelledby="token-dialog-title">
  <div class="dialog-head">
    <div class="min0">
      <h2 class="dialog-title" id="token-dialog-title">${T('tokens.new')}</h2>
      <p class="dialog-desc">${T('tokens.dialogDescScope')}</p>
    </div>
    <button type="button" class="btn btn-ghost btn-icon" data-close aria-label="${T('common.close')}">${icon('x')}</button>
  </div>
  <form id="token-form" class="dialog-form">
    <div class="dialog-body">
      <label class="field">
        <span>${T('common.name')}</span>
        <input type="text" name="name" required maxlength="80" placeholder="${T('tokens.namePlaceholder')}" autocomplete="off">
        <small class="hint">${T('tokens.nameHint')}</small>
      </label>
      <fieldset class="field">
        <legend>${T('tokens.scope')}</legend>
        <div class="radio-cards">
          <label class="radio-card"><input type="radio" name="scope" value="publish" checked><span><strong>${T('tokens.scope.publish')}</strong><small>${T('tokens.scope.publishDesc')}</small></span></label>
          <label class="radio-card"><input type="radio" name="scope" value="full"><span><strong>${T('tokens.scope.full')}</strong><small>${T('tokens.scope.fullDesc')}</small></span></label>
        </div>
      </fieldset>
      <label class="field">
        <span>${T('tokens.expires')}</span>
        <select name="expires">
          ${['30d', '90d', '1y', 'never'].map((e) => `<option value="${e}"${e === '90d' ? ' selected' : ''}>${T(`tokens.expires.${e}`)}</option>`).join('')}
        </select>
      </label>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn" data-close>${T('common.cancel')}</button>
      <button type="submit" class="btn btn-primary">${T('tokens.create')}</button>
    </div>
  </form>
  <div id="token-created" hidden>
    <div class="dialog-body stack">
      <p class="note note-warn">${icon('alert')}<span>${T('tokens.copyNow')}</span></p>
      <div class="copy-field">
        <code class="mono" id="new-token-value"></code>
        <button type="button" class="btn btn-sm" id="new-token-copy">${icon('copy')}<span>${T('common.copy')}</span></button>
      </div>
      <div>
        <p class="label">${T('tokens.terminal')}</p>
        <div class="code">${codeCopy}<pre><code>mirage login --token <span id="new-token-inline"></span></code></pre></div>
      </div>
      <div>
        <p class="label">${T('tokens.connector')} <span class="subtle">${T('tokens.containsToken')}</span></p>
        <div class="code">${codeCopy}<pre><code>${esc(publicUrl)}/mcp/<span id="new-token-mcp"></span></code></pre></div>
      </div>
    </div>
    <div class="dialog-foot"><button type="button" class="btn btn-primary" data-close>${T('tokens.done')}</button></div>
  </div>
</dialog>`;
}

/** Panel "Perfil": avatar (dibujo + color, radios nativos → flechas y foco visibles), nombre y email. */
function profilePanel(user: User, locale: Locale): string {
  const T = (k: string) => esc(t(locale, k));
  const cur = resolveAvatar(user);
  const groups = (['formal', 'semi', 'fun'] as const)
    .map((g) => {
      const items = AVATARS.filter((a) => a.group === g)
        .map(
          (a) => `<label class="av-opt" title="${T(`avatar.${a.id}`)}"><input type="radio" name="avatar" value="${a.id}" aria-label="${T(`avatar.${a.id}`)}"${a.id === cur.id ? ' checked' : ''}>${avatarSvg({ id: user.id, avatar: `${a.id}:${cur.color}` }, 40)}</label>`,
        )
        .join('');
      return `<div class="av-group"><span class="av-group-label" aria-hidden="true">${T(`profile.group.${g}`)}</span><div class="av-grid">${items}</div></div>`;
    })
    .join('');
  const swatches = AVATAR_COLOR_IDS.map(
    (c) => `<label class="av-swatch" title="${T(`avatarColor.${c}`)}"><input type="radio" name="color" value="${c}" aria-label="${T(`avatarColor.${c}`)}"${c === cur.color ? ' checked' : ''}><span class="av" data-avc="${c}" aria-hidden="true"></span></label>`,
  ).join('');
  return `<div class="panel panel-split profile-panel">
    <div class="panel-aside">
      <h3>${T('profile.title')}</h3>
      <p class="muted">${T('profile.desc')}</p>
      <div class="av-preview" id="avatar-preview">${avatarSvg(user, 72)}</div>
    </div>
    <form id="profile-form" class="stack" novalidate>
      <fieldset class="field">
        <legend>${T('profile.figure')}</legend>
        <div class="av-groups">${groups}</div>
      </fieldset>
      <fieldset class="field">
        <legend>${T('profile.color')}</legend>
        <div class="av-swatches">${swatches}</div>
      </fieldset>
      <div class="stack narrow">
        <label class="field"><span>${T('profile.name')}</span><input type="text" name="name" maxlength="100" autocomplete="name" value="${esc(user.name)}"></label>
        <label class="field"><span>${T('profile.email')}</span><input type="email" name="email" required autocomplete="email" value="${esc(user.email)}"></label>
        <label class="field" id="profile-pw-field" hidden><span>${T('profile.currentPassword')}</span><input type="password" name="currentPassword" autocomplete="current-password"><small class="hint">${T('profile.currentPasswordHint')}</small></label>
        <div><button type="submit" class="btn btn-primary">${T('profile.save')}</button></div>
      </div>
    </form>
  </div>`;
}

export const SETTINGS_SECTIONS = ['profile', 'preferences', 'security', 'tokens', 'connect'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
const SECTION_ICON: Record<SettingsSection, string> = { profile: 'user', preferences: 'monitor', security: 'lock', tokens: 'key', connect: 'terminal' };
const sectionHref = (s: SettingsSection) => (s === 'profile' ? '/settings' : `/settings/${s}`);

function passwordPanel(user: User, locale: Locale): string {
  const T = (k: string) => esc(t(locale, k));
  const signedIn = T('tokens.signedInAs').replace('{email}', `<span class="mono">${esc(user.email)}</span>`);
  return `<div class="panel panel-split">
    <div class="panel-aside">
      <h3>${T('tokens.changePassword')}</h3>
      <p class="muted">${signedIn}</p>
    </div>
    <form id="password-form" class="stack narrow">
      <label class="field">
        <span>${T('tokens.currentPassword')}</span>
        <input type="password" name="current" autocomplete="current-password" required>
      </label>
      <label class="field">
        <span>${T('tokens.newPassword')}</span>
        <input type="password" name="password" autocomplete="new-password" minlength="8" required>
      </label>
      <label class="field">
        <span>${T('tokens.repeatPassword')}</span>
        <input type="password" name="password2" autocomplete="new-password" minlength="8" required>
      </label>
      <label class="check"><input type="checkbox" name="revokeTokens"><span>${T('tokens.revokeTokensToo')}</span></label>
      <div><button type="submit" class="btn btn-primary">${T('tokens.changePassword')}</button></div>
    </form>
  </div>`;
}

/** Tema (en este navegador) e idioma (en la cuenta). app.js marca el tema guardado y aplica los cambios al momento. */
function preferencesPanel(user: User, locale: Locale): string {
  const T = (k: string) => esc(t(locale, k));
  const themes = (['system', 'light', 'dark'] as const)
    .map((th) => `<label class="radio-card"><input type="radio" name="theme" value="${th}"${th === 'system' ? ' checked' : ''}><span><strong>${icon(th === 'system' ? 'monitor' : th === 'light' ? 'sun' : 'moon')} ${T(`ui.theme.${th}`)}</strong></span></label>`)
    .join('');
  const pref = user.locale ?? '';
  const langs = [['', t(locale, 'ui.lang.auto')], ...Object.entries(LOCALE_NAMES)]
    .map(([v, name]) => `<label class="radio-card"><input type="radio" name="locale" value="${esc(v)}"${v === pref ? ' checked' : ''}${v ? ` lang="${esc(v)}"` : ''}><span><strong>${esc(name)}</strong></span></label>`)
    .join('');
  return `<div class="panel panel-split">
    <div class="panel-aside"><h3>${T('ui.theme')}</h3><p class="muted">${T('settings.themeDesc')}</p></div>
    <fieldset class="field"><legend class="sr-only">${T('ui.theme')}</legend><div class="radio-cards radio-cards-3" id="pref-theme">${themes}</div></fieldset>
  </div>
  <div class="panel panel-split">
    <div class="panel-aside"><h3>${T('ui.lang')}</h3><p class="muted">${T('settings.langDesc')}</p></div>
    <fieldset class="field"><legend class="sr-only">${T('ui.lang')}</legend><div class="radio-cards radio-cards-3" id="pref-locale">${langs}</div></fieldset>
  </div>`;
}

/** /settings[/<sección>]: Perfil · Preferencias · Seguridad · Tokens de API · Conectar (CLI y MCP). */
export function settingsPage(opts: { user: User; section: SettingsSection; tokens: ApiToken[]; workspaces?: Workspace[]; publicUrl: string; locale: Locale }): string {
  const { locale, section } = opts;
  const T = (k: string) => esc(t(locale, k));
  const publicUrl = opts.publicUrl.replace(/\/+$/, '');
  const nav = SETTINGS_SECTIONS.map(
    (s) => `<a class="settings-tab" href="${sectionHref(s)}"${s === section ? ' aria-current="page"' : ''}>${icon(SECTION_ICON[s])}<span>${T(`ui.settings.${s}`)}</span></a>`,
  ).join('');
  let content: string;
  let actions: string | undefined;
  if (section === 'profile') content = profilePanel(opts.user, locale);
  else if (section === 'preferences') content = preferencesPanel(opts.user, locale);
  else if (section === 'security') content = passwordPanel(opts.user, locale);
  else if (section === 'tokens') {
    actions = `<button type="button" class="btn btn-primary" id="btn-new-token" aria-label="${T('tokens.new')}">${icon('plus')}<span>${T('tokens.new')}</span></button>`;
    content = `<div class="section-head"><p class="muted">${T('tokens.sub')}</p>${actions}</div><div id="tokens-list"></div>${tokenDialog(locale, publicUrl)}`;
  } else content = `<p class="muted section-lead">${T('settings.connectDesc')}</p><div class="panel">${connectTabs(locale, publicUrl)}</div>`;
  const title = t(locale, `ui.settings.${section}`);
  const body = `${pageHead(t(locale, 'nav.settings'), { sub: t(locale, 'settings.sub') })}
<div class="settings">
  <nav class="settings-nav" aria-label="${T('nav.settings')}">${nav}</nav>
  <section class="settings-body" aria-labelledby="settings-h">
    <h2 class="${section === 'tokens' || section === 'connect' ? 'section-title' : 'sr-only'}" id="settings-h">${esc(title)}</h2>
    ${content}
  </section>
</div>`;

  return layout(`${title} · ${t(locale, 'nav.settings')}`, body, {
    page: 'settings',
    section,
    workspaces: opts.workspaces,
    user: opts.user,
    locale,
    data: { user: opts.user, section, tokens: opts.tokens, publicUrl },
  });
}
