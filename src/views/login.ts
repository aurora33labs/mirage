import { APP_NAME } from '../config.ts';
import { MIN_PASSWORD } from '../auth.ts';
import { t, LOCALES, LOCALE_NAMES } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { esc, layout } from './html.ts';
import { logoSvg } from './brand.ts';

/** Selector ES / EN: app.js guarda la cookie `lang` y recarga. */
function langSwitch(locale: Locale): string {
  const items = LOCALES.map((l) => `<button type="button" class="lang-opt" data-lang="${esc(l)}" lang="${esc(l)}" title="${esc(LOCALE_NAMES[l])}"${l === locale ? ' aria-current="true"' : ''}><span aria-hidden="true">${esc(l.toUpperCase())}</span><span class="sr-only">${esc(LOCALE_NAMES[l])}</span></button>`).join('');
  return `<div class="lang-switch" role="group" aria-label="${esc(t(locale, 'login.language'))}">${items}</div>`;
}

export function loginPage(opts: { error?: string; next?: string; locale: Locale; forgot?: boolean }): string {
  const { locale } = opts;
  const T = (k: string) => esc(t(locale, k));
  const body = `<div class="auth-card">
  <div class="auth-brand">${logoSvg(22)}<span>${esc(APP_NAME)}</span>${langSwitch(locale)}</div>
  <h1>${T('login.title')}</h1>
  <p class="muted">${T('login.tagline')}</p>
  ${opts.error ? `<p class="form-error" role="alert">${T(opts.error)}</p>` : ''}
  <form method="post" action="/login" class="stack">
    <input type="hidden" name="next" value="${esc(opts.next ?? '')}">
    <label class="field">
      <span>${T('common.email')}</span>
      <input type="email" name="email" autocomplete="username" required autofocus>
    </label>
    <label class="field">
      <span>${T('common.password')}</span>
      <input type="password" name="password" autocomplete="current-password" required>
    </label>
    <button type="submit" class="btn btn-primary btn-block">${T('login.submit')}</button>
  </form>
  ${opts.forgot ? `<p class="auth-alt"><a href="/forgot">${T('forgot.link')}</a></p>` : ''}
</div>`;
  return layout(t(locale, 'login.title'), body, { page: 'login', nav: false, locale });
}

// ---------- invitación, «¿Olvidaste tu contraseña?» y restablecer ----------
// Páginas públicas con la misma tarjeta que el login. Los formularios se envían por POST normal (sin JS).

function authCard(locale: Locale, inner: string): string {
  return `<div class="auth-card">
  <div class="auth-brand">${logoSvg(22)}<span>${esc(APP_NAME)}</span>${langSwitch(locale)}</div>
  ${inner}
</div>`;
}
const errorP = (locale: Locale, key?: string, params?: Record<string, string | number>) =>
  key ? `<p class="form-error" role="alert">${esc(t(locale, key, params))}</p>` : '';

/** "en 47 horas" / "in 47 hours" (o minutos si falta menos de una hora). */
function expiresIn(locale: Locale, iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'always' });
  return ms >= 3600_000 ? rtf.format(Math.floor(ms / 3600_000), 'hour') : rtf.format(Math.max(1, Math.ceil(ms / 60_000)), 'minute');
}

function newPasswordFields(locale: Locale): string {
  const T = (k: string, p?: Record<string, string | number>) => esc(t(locale, k, p));
  return `<label class="field">
      <span>${T('common.password')}</span>
      <input type="password" name="password" autocomplete="new-password" required minlength="${MIN_PASSWORD}">
      <small class="hint">${T('invite.minPassword', { min: MIN_PASSWORD })}</small>
    </label>
    <label class="field">
      <span>${T('invite.password2')}</span>
      <input type="password" name="password2" autocomplete="new-password" required minlength="${MIN_PASSWORD}">
    </label>`;
}

export type InviteView = {
  email: string;
  role: 'admin' | 'user';
  access: { name: string; role: string }[];
  status: 'pending' | 'expired' | 'accepted';
  invited_by: { email: string; name: string } | null;
  expires_at: string;
};

export function invitePage(opts: { token: string; invite: InviteView; locale: Locale; error?: string; errorParams?: Record<string, string | number>; name?: string }): string {
  const { locale, invite } = opts;
  const T = (k: string, p?: Record<string, string | number>) => esc(t(locale, k, p));
  const inviter = invite.invited_by ? invite.invited_by.name || invite.invited_by.email : '';
  const access =
    invite.role === 'admin'
      ? `<li>${T('invite.asAdmin')}</li>`
      : invite.access.map((a) => `<li><strong>${esc(a.name)}</strong> <span class="subtle">· ${T(`ui.ws.role.${a.role}`)}</span></li>`).join('');
  const body = authCard(
    locale,
    `<h1>${T('invite.title')}</h1>
  <p class="muted">${inviter ? T('invite.by', { inviter, app: APP_NAME }) : T('invite.generic', { app: APP_NAME })}</p>
  ${access ? `<div class="invite-access"><p class="label">${T('invite.access')}</p><ul>${access}</ul></div>` : ''}
  ${errorP(locale, opts.error, opts.errorParams)}
  <form method="post" action="/invite/${esc(opts.token)}" class="stack">
    <label class="field">
      <span>${T('common.email')}</span>
      <input type="email" name="email" value="${esc(invite.email)}" autocomplete="username" readonly aria-readonly="true">
    </label>
    <label class="field">
      <span>${T('common.name')}</span>
      <input type="text" name="name" value="${esc(opts.name ?? '')}" autocomplete="name" required maxlength="100" autofocus>
    </label>
    ${newPasswordFields(locale)}
    <button type="submit" class="btn btn-primary btn-block">${T('invite.submit')}</button>
  </form>
  <p class="auth-alt subtle">${T('invite.expires', { when: expiresIn(locale, invite.expires_at) })}</p>`,
  );
  return layout(t(locale, 'invite.title'), body, { page: 'login', nav: false, locale });
}

/** Enlace de invitación caducado, usado, revocado o inexistente. */
export function inviteInvalidPage(opts: { locale: Locale; invite?: InviteView }): string {
  const { locale, invite } = opts;
  const T = (k: string, p?: Record<string, string | number>) => esc(t(locale, k, p));
  const inviter = invite?.invited_by ? invite.invited_by.name || invite.invited_by.email : '';
  const accepted = invite?.status === 'accepted';
  const body = authCard(
    locale,
    `<h1>${T(accepted ? 'invite.usedTitle' : 'invite.invalidTitle')}</h1>
  <p class="muted">${accepted ? T('invite.usedDesc') : inviter ? T('invite.invalidAsk', { inviter }) : T('invite.invalidDesc')}</p>
  <a class="btn btn-primary btn-block" href="/login">${T('login.title')}</a>`,
  );
  return layout(t(locale, accepted ? 'invite.usedTitle' : 'invite.invalidTitle'), body, { page: 'login', nav: false, locale });
}

export function forgotPage(opts: { locale: Locale; enabled: boolean; sent?: string; error?: string }): string {
  const { locale } = opts;
  const T = (k: string, p?: Record<string, string | number>) => esc(t(locale, k, p));
  const back = `<p class="auth-alt"><a href="/login">${T('forgot.back')}</a></p>`;
  let inner: string;
  if (!opts.enabled) inner = `<h1>${T('forgot.title')}</h1><p class="muted">${T('forgot.disabled')}</p>${back}`;
  else if (opts.sent !== undefined)
    inner = `<h1>${T('forgot.sentTitle')}</h1>
  <p class="muted" role="status">${T('forgot.sent', { email: opts.sent })}</p>${back}`;
  else
    inner = `<h1>${T('forgot.title')}</h1>
  <p class="muted">${T('forgot.desc')}</p>
  ${errorP(locale, opts.error)}
  <form method="post" action="/forgot" class="stack">
    <label class="field">
      <span>${T('common.email')}</span>
      <input type="email" name="email" autocomplete="username" required autofocus>
    </label>
    <button type="submit" class="btn btn-primary btn-block">${T('forgot.submit')}</button>
  </form>
  ${back}`;
  return layout(t(locale, 'forgot.title'), authCard(locale, inner), { page: 'login', nav: false, locale });
}

export function resetPage(opts: { token: string; email: string; locale: Locale; error?: string; errorParams?: Record<string, string | number> }): string {
  const { locale } = opts;
  const T = (k: string, p?: Record<string, string | number>) => esc(t(locale, k, p));
  const body = authCard(
    locale,
    `<h1>${T('reset.title')}</h1>
  <p class="muted">${T('reset.for', { email: opts.email })}</p>
  ${errorP(locale, opts.error, opts.errorParams)}
  <form method="post" action="/reset/${esc(opts.token)}" class="stack">
    <input type="email" name="email" value="${esc(opts.email)}" autocomplete="username" hidden>
    ${newPasswordFields(locale)}
    <button type="submit" class="btn btn-primary btn-block">${T('reset.submit')}</button>
  </form>`,
  );
  return layout(t(locale, 'reset.title'), body, { page: 'login', nav: false, locale });
}

export function resetInvalidPage(opts: { locale: Locale; forgot: boolean }): string {
  const { locale } = opts;
  const T = (k: string) => esc(t(locale, k));
  const body = authCard(
    locale,
    `<h1>${T('reset.invalidTitle')}</h1>
  <p class="muted">${T('reset.invalidDesc')}</p>
  ${opts.forgot ? `<a class="btn btn-primary btn-block" href="/forgot">${T('reset.again')}</a>` : ''}
  <p class="auth-alt"><a href="/login">${T('forgot.back')}</a></p>`,
  );
  return layout(t(locale, 'reset.invalidTitle'), body, { page: 'login', nav: false, locale });
}
