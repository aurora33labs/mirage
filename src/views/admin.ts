import type { User, Site, Workspace } from '../types.ts';
import { MAX_UPLOAD_MB } from '../config.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { esc, layout } from './html.ts';
import { icon } from './icons.ts';
import { pageHead, sitesSection, detailDrawer, publishDialog, qrDialog } from './parts.ts';

/** Admin → Correo: estado del proveedor y formulario SMTP. app.js lo rellena con data.mail. */
/** Administración → Almacenamiento: uso de Mirage contra su tope, disco del servidor y el formulario (app.js: initStoragePanel). */
function storagePanel(locale: Locale): string {
  const T = (k: string) => esc(t(locale, k));
  return `<div class="storage-status" id="storage-status" aria-live="polite"></div>
<div class="panel panel-split">
  <div class="panel-aside">
    <h3>${T('admin.storage.title')}</h3>
    <p class="muted">${T('admin.storage.desc')}</p>
    <p class="muted small">${T('admin.storage.note')}</p>
  </div>
  <form id="storage-form" class="stack" novalidate>
    <div class="form-grid">
      <label class="field"><span>${T('admin.storage.limit')}</span><input type="text" name="limit_gb" inputmode="decimal" autocomplete="off" placeholder="20"><small class="hint">${T('admin.storage.limitHint')}</small></label>
      <label class="field"><span>${T('admin.storage.reserve')}</span><input type="text" name="reserve_gb" inputmode="decimal" autocomplete="off" placeholder="1"><small class="hint">${T('admin.storage.reserveHint')}</small></label>
    </div>
    <div class="form-actions"><button type="submit" class="btn btn-primary">${T('admin.storage.save')}</button></div>
  </form>
</div>`;
}

function mailPanel(locale: Locale): string {
  const T = (k: string) => esc(t(locale, k));
  return `<div class="mail-status" id="mail-status" aria-live="polite"></div>
<div class="panel panel-split">
  <div class="panel-aside">
    <h3>${T('ui.mail.smtp.title')}</h3>
    <p class="muted" id="smtp-desc">${T('ui.mail.smtp.desc')}</p>
  </div>
  <form id="smtp-form" class="stack" novalidate>
    <div class="form-grid">
      <label class="field field-wide"><span>${T('ui.mail.smtp.host')}</span><input type="text" name="host" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="smtp.example.com"></label>
      <label class="field"><span>${T('ui.mail.smtp.port')}</span><input type="text" name="port" inputmode="numeric" pattern="[0-9]{1,5}" maxlength="5" autocomplete="off" placeholder="587"></label>
      <label class="field"><span>${T('ui.mail.smtp.security')}</span>
        <select name="security">
          <option value="starttls">${T('ui.mail.smtp.starttls')}</option>
          <option value="tls">${T('ui.mail.smtp.tls')}</option>
          <option value="none">${T('ui.mail.smtp.none')}</option>
        </select>
      </label>
      <label class="field"><span>${T('ui.mail.smtp.user')}</span><input type="text" name="user" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
      <label class="field"><span>${T('ui.mail.smtp.pass')}</span><input type="password" name="pass" autocomplete="new-password"><small class="hint" id="smtp-pass-hint"></small></label>
      <label class="field field-wide"><span>${T('ui.mail.smtp.from')}</span><input type="text" name="from" autocomplete="off" spellcheck="false" placeholder="Mirage &lt;no-reply@example.com&gt;"><small class="hint">${T('ui.mail.smtp.fromHint')}</small></label>
    </div>
    <div class="form-actions mail-actions">
      <button type="button" class="btn btn-ghost btn-danger" id="smtp-clear" hidden>${T('ui.mail.smtp.clear')}</button>
      <button type="button" class="btn" id="mail-test">${icon('mail')}<span>${T('ui.mail.test')}</span></button>
      <button type="submit" class="btn btn-primary">${T('ui.mail.smtp.save')}</button>
    </div>
  </form>
</div>`;
}

export function adminPage(opts: { user: User; users: User[]; sites: Site[]; workspaces?: Workspace[]; invites: unknown[]; mail: unknown; storage: unknown; publicUrl: string; locale: Locale }): string {
  const workspaces = opts.workspaces ?? [];
  const { locale } = opts;
  const T = (k: string) => esc(t(locale, k));
  const publicUrl = opts.publicUrl.replace(/\/+$/, '');
  const body = `${pageHead(t(locale, 'admin.title'), { sub: t(locale, 'admin.sub') })}
<div class="tabs tabs-page" role="tablist" aria-label="${T('admin.sections')}" id="admin-tabs">
  <button type="button" role="tab" class="tab" id="atab-sites" aria-controls="apanel-sites" aria-selected="true" tabindex="0" data-tab="sites">${T('nav.sites')} <span class="tab-count" id="sites-count"></span></button>
  <button type="button" role="tab" class="tab" id="atab-users" aria-controls="apanel-users" aria-selected="false" tabindex="-1" data-tab="users">${T('admin.users')} <span class="tab-count" id="users-count"></span></button>
  <button type="button" role="tab" class="tab" id="atab-workspaces" aria-controls="apanel-workspaces" aria-selected="false" tabindex="-1" data-tab="workspaces">${T('ws.tab')} <span class="tab-count" id="ws-count">${workspaces.length || ''}</span></button>
  <button type="button" role="tab" class="tab" id="atab-mail" aria-controls="apanel-mail" aria-selected="false" tabindex="-1" data-tab="mail">${T('ui.mail.tab')}</button>
  <button type="button" role="tab" class="tab" id="atab-storage" aria-controls="apanel-storage" aria-selected="false" tabindex="-1" data-tab="storage">${T('admin.storage.tab')}</button>
</div>
<section class="tabpanel tabpanel-page" role="tabpanel" id="apanel-sites" aria-labelledby="atab-sites">
${sitesSection(locale, { admin: true })}
</section>
<section class="tabpanel tabpanel-page" role="tabpanel" id="apanel-users" aria-labelledby="atab-users" hidden>
  <div class="section-head">
    <p class="muted">${T('admin.usersNote')}</p>
    <button type="button" class="btn btn-primary" id="btn-invite">${icon('plus')}<span>${T('ui.invite.open')}</span></button>
  </div>
  <div id="invites-list"></div>
  <div id="users-list"></div>
</section>
<section class="tabpanel tabpanel-page" role="tabpanel" id="apanel-workspaces" aria-labelledby="atab-workspaces" hidden>
  <div class="section-head">
    <p class="muted">${T('ws.adminNote')}</p>
    <button type="button" class="btn btn-primary" id="btn-new-ws">${icon('plus')}<span>${T('ws.new')}</span></button>
  </div>
  <div id="ws-list"></div>
</section>
<section class="tabpanel tabpanel-page" role="tabpanel" id="apanel-mail" aria-labelledby="atab-mail" hidden>
${mailPanel(locale)}
</section>
<section class="tabpanel tabpanel-page" role="tabpanel" id="apanel-storage" aria-labelledby="atab-storage" hidden>
${storagePanel(locale)}
</section>
${publishDialog(locale)}
${detailDrawer(locale, true)}
${qrDialog(locale)}`;

  return layout(t(locale, 'admin.title'), body, {
    page: 'admin',
    user: opts.user,
    locale,
    workspaces,
    scripts: ['/static/fflate.min.js', '/static/qr.js'],
    data: { user: opts.user, users: opts.users, sites: opts.sites, workspaces, invites: opts.invites, mail: opts.mail, storage: opts.storage, publicUrl, maxUploadMb: MAX_UPLOAD_MB },
  });
}
