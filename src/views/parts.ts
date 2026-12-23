import { DEFAULT_EXPIRY, EXPIRY_OPTIONS, MAX_UPLOAD_MB, TRASH_DAYS } from '../config.ts';
import { esc } from './html.ts';
import { icon } from './icons.ts';
import { t, tp } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';

/** Etiqueta de una opción de expiración (clave "expiry.<k>"). */
export const expiryLabel = (locale: Locale, k: string): string => t(locale, `expiry.${k}`);

/** <option>s de expiración. `keep` añade una primera opción "Sin cambios" (valor vacío). */
export function expiryOptions(locale: Locale, selected: string = DEFAULT_EXPIRY, keep?: string): string {
  const opts = Object.keys(EXPIRY_OPTIONS).map(
    (k) => `<option value="${esc(k)}"${k === selected && !keep ? ' selected' : ''}>${esc(expiryLabel(locale, k))}</option>`,
  );
  if (keep) opts.unshift(`<option value="" selected>${esc(keep)}</option>`);
  return opts.join('');
}

const closeBtn = (label: string) =>
  `<button type="button" class="btn btn-ghost btn-icon" data-close aria-label="${esc(label)}">${icon('x')}</button>`;

/** Cabecera de página: título (+ contador opcional) y acciones a la derecha. */
export function pageHead(title: string, opts: { sub?: string; subMono?: boolean; countId?: string; badge?: string; actions?: string; lead?: string } = {}): string {
  return `<div class="page-head">
  <div class="min0">
    <h1>${opts.lead ? `${opts.lead} ` : ''}<span class="page-title-text">${esc(title)}</span>${opts.badge ? ` ${opts.badge}` : ''}${opts.countId ? ` <span class="count" id="${esc(opts.countId)}"></span>` : ''}</h1>
    ${opts.sub ? `<p class="page-sub${opts.subMono ? ' mono' : ''}">${esc(opts.sub)}</p>` : ''}
  </div>
  ${opts.actions ? `<div class="page-actions">${opts.actions}</div>` : ''}
</div>`;
}

/** Barra de herramientas + contenedor de la lista de sitios (dashboard y admin). */
export function sitesSection(locale: Locale, opts: { admin: boolean }): string {
  return `<div class="toolbar" role="toolbar" aria-label="${esc(t(locale, 'sites.toolbar'))}">
  <div class="search">
    ${icon('search')}
    <input type="search" id="sites-q" placeholder="${esc(t(locale, 'sites.search'))}" aria-label="${esc(t(locale, 'sites.search'))}" aria-keyshortcuts="/" autocomplete="off" spellcheck="false">
    <kbd aria-hidden="true">/</kbd>
  </div>
  <button type="button" class="btn" id="sites-filter-btn">${icon('filter')}<span id="sites-filter-label">${esc(t(locale, 'ui.filter.all'))}</span>${icon('chevronDown')}</button>
  ${opts.admin ? `<button type="button" class="btn" id="sites-owner-btn">${icon('user')}<span id="sites-owner-label">${esc(t(locale, 'ui.owner.all'))}</span>${icon('chevronDown')}</button>` : ''}
  <button type="button" class="btn" id="sites-sort-btn">${icon('sort')}<span id="sites-sort-label">${esc(t(locale, 'ui.sort.recent'))}</span>${icon('chevronDown')}</button>
  <span class="toolbar-spacer"></span>
  <div class="segmented" role="group" aria-label="${esc(t(locale, 'sites.view'))}">
    <button type="button" class="seg-btn" data-view="list" aria-pressed="false" title="${esc(t(locale, 'sites.viewList'))}">${icon('list')}<span class="sr-only">${esc(t(locale, 'sites.viewList'))}</span></button>
    <button type="button" class="seg-btn" data-view="cards" aria-pressed="false" title="${esc(t(locale, 'sites.viewCards'))}">${icon('grid')}<span class="sr-only">${esc(t(locale, 'sites.viewCards'))}</span></button>
  </div>
</div>
<div id="sites-view" class="sites-view"></div>`;
}

/** Panel de detalle de un sitio: vista previa, archivos, versiones y ajustes.
 *  El iframe SIEMPRE lleva sandbox sin allow-same-origin (el panel comparte origen con los sitios). */
// Pantallas del preview: el sitio se dibuja a ese ancho real y se escala si no cabe (app.js fitPreview).
const PREVIEW_SIZES = [
  { w: 2560, icon: 'monitor', name: 'detail.ultrawide', short: 'UW' },
  { w: 1920, icon: 'monitor', name: 'detail.desktop', short: '1920' },
  { w: 1440, icon: 'monitor', name: 'detail.desktop', short: '1440' },
  { w: 768, icon: 'tablet', name: 'detail.tablet', short: '' },
  { w: 390, icon: 'phone', name: 'detail.mobile', short: '' },
] as const;
const DEFAULT_PREVIEW_W = 1440;

export function detailDrawer(locale: Locale, isAdmin: boolean): string {
  const tab = (id: string, label: string, selected = false) =>
    `<button type="button" role="tab" class="tab" id="dtab-${id}" aria-controls="dpanel-${id}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" data-tab="${id}">${esc(label)}</button>`;
  return `<dialog id="detail" class="drawer" aria-labelledby="detail-title">
  <div class="drawer-inner">
    <header class="drawer-head">
      <div class="min0 drawer-titles">
        <h2 id="detail-title" class="ellipsis"></h2>
        <div class="drawer-url">
          <a class="mono ellipsis" id="detail-url" href="#" target="_blank" rel="noopener"></a>
          <button type="button" class="btn btn-ghost btn-icon btn-xs" id="detail-copy" aria-label="${esc(t(locale, 'common.copyLink'))}" title="${esc(t(locale, 'common.copyLink'))}">${icon('copy')}</button>
        </div>
      </div>
      <div class="drawer-actions">
        <a class="btn" id="detail-open" href="#" target="_blank" rel="noopener" aria-label="${esc(t(locale, 'detail.openInTab'))}">${icon('open')}<span>${esc(t(locale, 'common.open'))}</span></a>
        <button type="button" class="btn btn-ghost btn-icon" id="detail-more" aria-label="${esc(t(locale, 'detail.more'))}">${icon('more')}</button>
        ${closeBtn(t(locale, 'detail.closePanel'))}
      </div>
    </header>
    <div class="drawer-tabbar">
      <div class="tabs" role="tablist" aria-label="${esc(t(locale, 'detail.sections'))}" id="detail-tabs">
        ${tab('preview', t(locale, 'detail.tab.preview'), true)}${tab('files', t(locale, 'detail.tab.files'))}${tab('versions', t(locale, 'detail.tab.versions'))}${tab('stats', t(locale, 'detail.tab.stats'))}${tab('settings', t(locale, 'detail.tab.settings'))}
      </div>
      <div class="preview-tools" id="detail-tools">
        <span class="small subtle preview-scale" id="detail-scale" aria-live="polite"></span>
        <div class="segmented" role="group" aria-label="${esc(t(locale, 'detail.previewWidth'))}">
          ${PREVIEW_SIZES.map((p) => {
            const name = t(locale, p.name);
            const label = p.short ? t(locale, 'detail.widthPx', { name, px: p.w }) : name;
            return `<button type="button" class="seg-btn" data-width="${p.w}" aria-pressed="${p.w === DEFAULT_PREVIEW_W}" title="${esc(label)}">${icon(p.icon)}${p.short ? `<span class="seg-label" aria-hidden="true">${esc(p.short)}</span>` : ''}<span class="sr-only">${esc(label)}</span></button>`;
          }).join('')}
        </div>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" id="detail-reload" aria-label="${esc(t(locale, 'detail.reloadPreview'))}" title="${esc(t(locale, 'detail.reload'))}">${icon('refresh')}</button>
      </div>
    </div>
    <section class="tabpanel tabpanel-preview" role="tabpanel" id="dpanel-preview" aria-labelledby="dtab-preview">
      <div class="preview-stage" id="detail-stage" data-width="${DEFAULT_PREVIEW_W}">
        <div class="preview-viewport" id="detail-viewport">
          <iframe id="detail-frame" title="${esc(t(locale, 'detail.frameTitle'))}" sandbox="allow-scripts allow-forms allow-popups" referrerpolicy="no-referrer" src="about:blank"></iframe>
        </div>
      </div>
    </section>
    <section class="tabpanel" role="tabpanel" id="dpanel-files" aria-labelledby="dtab-files" hidden>
      <p class="panel-note" id="detail-files-count"></p>
      <ul class="file-list" id="detail-files"></ul>
    </section>
    <section class="tabpanel" role="tabpanel" id="dpanel-versions" aria-labelledby="dtab-versions" hidden>
      <p class="panel-note">${esc(t(locale, 'detail.versionsNote'))}</p>
      <div id="detail-versions" aria-live="polite"></div>
    </section>
    <section class="tabpanel" role="tabpanel" id="dpanel-stats" aria-labelledby="dtab-stats" hidden>
      <div id="detail-stats" class="stats stats-site" aria-busy="true"></div>
    </section>
    <section class="tabpanel" role="tabpanel" id="dpanel-settings" aria-labelledby="dtab-settings" hidden>
      <form id="settings-form" class="settings-form" novalidate>
        <label class="field">
          <span>${esc(t(locale, 'common.title'))}</span>
          <input type="text" name="title" maxlength="200" placeholder="${esc(t(locale, 'detail.untitled'))}" autocomplete="off">
        </label>
        <label class="field">
          <span>${esc(t(locale, 'tags.note'))}</span>
          <textarea name="note" rows="3" maxlength="1000" placeholder="${esc(t(locale, 'tags.notePlaceholder'))}" aria-describedby="settings-note-hint"></textarea>
          <small class="hint" id="settings-note-hint"></small>
        </label>
        <div class="field">
          <label for="settings-tags-input">${esc(t(locale, 'tags.label'))}</label>
          <div class="tag-input" id="settings-tags">
            <span class="tag-chips" id="settings-tags-list"></span>
            <input type="text" id="settings-tags-input" list="settings-tags-dl" maxlength="32" autocomplete="off" spellcheck="false" placeholder="${esc(t(locale, 'tags.add'))}" aria-describedby="settings-tags-hint">
          </div>
          <datalist id="settings-tags-dl"></datalist>
          <small class="hint" id="settings-tags-hint">${esc(t(locale, 'tags.hint'))}</small>
        </div>
        <label class="field">
          <span>${esc(t(locale, 'sites.settings.slug'))}</span>
          <span class="input-prefix"><span class="mono" aria-hidden="true" id="settings-slug-prefix">/s/</span><input type="text" name="slug" required maxlength="63" pattern="[a-z0-9][a-z0-9\\-]{0,62}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="settings-slug-hint"></span>
          <small class="hint" id="settings-slug-hint">${esc(t(locale, 'sites.settings.slugHint'))}</small>
        </label>
        <div id="settings-redirects" class="redirects" hidden></div>
        <label class="field" id="settings-space-field" hidden>
          <span>${esc(t(locale, 'ui.ws.label'))}</span>
          <select name="workspace" aria-describedby="settings-space-hint"></select>
          <small class="hint" id="settings-space-hint">${esc(t(locale, 'ui.ws.settings.hint'))}</small>
        </label>
        ${isAdmin ? `<label class="field" id="settings-owner-field" hidden>
          <span>${esc(t(locale, 'sites.settings.owner'))}</span>
          <select name="owner_id"></select>
        </label>` : ''}
        <fieldset class="field">
          <legend>${esc(t(locale, 'detail.visibility'))}</legend>
          <div class="radio-cards">
            <label class="radio-card"><input type="radio" name="visibility" value="public"><span><strong>${esc(t(locale, 'detail.public'))}</strong><small>${esc(t(locale, 'detail.publicHint'))}</small></span></label>
            <label class="radio-card"><input type="radio" name="visibility" value="password"><span><strong>${esc(t(locale, 'detail.password'))}</strong><small>${esc(t(locale, 'detail.passwordHint'))}</small></span></label>
          </div>
        </fieldset>
        <label class="field" id="settings-password-field" hidden>
          <span>${esc(t(locale, 'detail.sitePassword'))}</span>
          <input type="password" name="password" autocomplete="new-password" minlength="1">
          <small class="hint" id="settings-password-hint"></small>
        </label>
        <div class="field">
          <label for="settings-expires">${esc(t(locale, 'detail.expiry'))}</label>
          <div class="expiry-row">
            <select name="expires" id="settings-expires" aria-describedby="settings-expiry-hint">${expiryOptions(locale, DEFAULT_EXPIRY, t(locale, 'detail.noChange'))}</select>
            <button type="button" class="btn" id="settings-extend">${icon('clock')}<span>${esc(t(locale, 'sites.detail.extend'))}</span></button>
          </div>
          <small class="hint" id="settings-expiry-hint"></small>
        </div>
        ${isAdmin ? `<div class="field">
          <label class="switch">
            <input type="checkbox" name="sandbox" role="switch">
            <span class="switch-track" aria-hidden="true"></span>
            <span>${esc(t(locale, 'detail.sandbox'))}</span>
          </label>
          <small class="hint" id="settings-sandbox-hint">${esc(t(locale, 'detail.sandboxHint'))}</small>
        </div>` : ''}
        <div class="form-actions"><button type="submit" class="btn btn-primary">${esc(t(locale, 'detail.save'))}</button></div>
      </form>
      <div class="danger-zone" id="detail-danger">
        <div class="min0">
          <h3>${esc(t(locale, 'detail.deleteTitle'))}</h3>
          <p>${esc(TRASH_DAYS > 0 ? tp(locale, 'sites.detail.deleteDescTrash', TRASH_DAYS) : t(locale, 'detail.deleteDesc'))}</p>
        </div>
        <button type="button" class="btn btn-danger" id="detail-delete">${icon('trash')}<span>${esc(t(locale, 'detail.deleteTitle'))}</span></button>
      </div>
    </section>
  </div>
</dialog>`;
}

/** Diálogo de publicación (nuevo sitio o re-subir). app.js reutiliza la lógica de subida. */
export function publishDialog(locale: Locale): string {
  return `<dialog id="publish" class="dialog dialog-md" aria-labelledby="publish-title">
  <div class="dialog-head">
    <div class="min0">
      <h2 class="dialog-title" id="publish-title">${esc(t(locale, 'ui.publish.titleNew'))}</h2>
      <p class="dialog-desc" id="publish-sub">${esc(t(locale, 'ui.publish.subNew'))}</p>
    </div>
    ${closeBtn(t(locale, 'common.close'))}
  </div>

  <div class="publish-step" id="publish-pick">
    <div class="drop" id="publish-drop">
      <span class="drop-icon">${icon('upload', 20)}</span>
      <p class="drop-title">${esc(t(locale, 'publish.dropTitle'))}</p>
      <p class="drop-sub">${esc(t(locale, 'publish.dropSub', { mb: MAX_UPLOAD_MB }))}</p>
      <div class="drop-actions">
        <button type="button" class="btn btn-primary" id="btn-pick-dir">${icon('folder')}<span>${esc(t(locale, 'publish.pickDir'))}</span></button>
        <button type="button" class="btn" id="btn-pick-files">${icon('file')}<span>${esc(t(locale, 'publish.pickFiles'))}</span></button>
      </div>
    </div>
    <input type="file" id="pick-dir" webkitdirectory directory multiple hidden>
    <input type="file" id="pick-files" multiple hidden>
  </div>

  <form class="publish-step" id="stage" hidden novalidate aria-label="${esc(t(locale, 'publish.details'))}">
    <div class="selection">
      <span class="selection-icon">${icon('folder')}</span>
      <div class="min0 grow">
        <div class="selection-name ellipsis" id="stage-name"></div>
        <div class="selection-info" id="stage-info"></div>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" id="stage-change">${esc(t(locale, 'publish.change'))}</button>
    </div>
    <div class="form-grid">
      <label class="field field-wide" id="stage-space-field" hidden>
        <span>${esc(t(locale, 'ui.ws.publishSpace'))}</span>
        <select name="space" id="stage-space"></select>
      </label>
      <label class="field field-wide">
        <span>${esc(t(locale, 'publish.slug'))}</span>
        <div class="input-prefix"><span class="mono" id="stage-slug-prefix">/s/</span><input type="text" name="slug" id="stage-slug" required maxlength="63" pattern="[a-z0-9][a-z0-9\\-]{0,62}" autocomplete="off" spellcheck="false" autocapitalize="off"></div>
      </label>
      <label class="field">
        <span>${esc(t(locale, 'common.title'))} <span class="subtle">${esc(t(locale, 'common.optional'))}</span></span>
        <input type="text" name="title" id="stage-title" maxlength="200" autocomplete="off">
      </label>
      <label class="field">
        <span>${esc(t(locale, 'publish.expires'))}</span>
        <select name="expires" id="stage-expires" data-default="${esc(DEFAULT_EXPIRY)}">
          <option value="" id="stage-expires-keep" hidden disabled>${esc(t(locale, 'publish.keepExpiry'))}</option>
          ${expiryOptions(locale, DEFAULT_EXPIRY)}
        </select>
      </label>
    </div>
    <p class="note" id="stage-warn" hidden></p>
    <div class="progress" id="stage-progress" hidden>
      <div class="progress-bar"><div class="progress-fill" id="stage-progress-fill"></div></div>
      <div class="progress-label" id="stage-progress-label" aria-live="polite"></div>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn" id="stage-cancel">${esc(t(locale, 'common.cancel'))}</button>
      <button type="submit" class="btn btn-primary" id="stage-submit">${esc(t(locale, 'ui.publish.submit'))}</button>
    </div>
  </form>

  <div class="publish-step" id="result" hidden role="status">
    <div class="result-head">${icon('check')}<span>${esc(t(locale, 'publish.done'))}</span></div>
    <div class="result-link-row">
      <a class="mono ellipsis" id="result-link" href="#" target="_blank" rel="noopener"></a>
      <button type="button" class="btn btn-sm" id="result-copy">${icon('copy')}<span>${esc(t(locale, 'common.copy'))}</span></button>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn btn-ghost" id="result-new">${esc(t(locale, 'publish.another'))}</button>
      <span class="grow"></span>
      <button type="button" class="btn" id="result-qr">${icon('qr')}<span>${esc(t(locale, 'publish.qr'))}</span></button>
      <a class="btn btn-primary" id="result-open" href="#" target="_blank" rel="noopener">${icon('open')}<span>${esc(t(locale, 'common.open'))}</span></a>
    </div>
  </div>
</dialog>`;
}

/** Overlay de pantalla completa al arrastrar archivos sobre la página. */
export function dropOverlay(locale: Locale): string {
  return `<div class="drop-overlay" id="drop-overlay" hidden aria-hidden="true">
  <div class="drop-overlay-box">
    ${icon('upload', 24)}
    <p class="drop-overlay-title">${esc(t(locale, 'publish.overlayTitle'))}</p>
    <p class="drop-overlay-sub">${esc(t(locale, 'publish.overlaySub'))}</p>
  </div>
</div>`;
}

/** Diálogo con el código QR del link (lo genera public/qr.js en el cliente). */
export function qrDialog(locale: Locale): string {
  return `<dialog id="qr-dialog" class="dialog dialog-sm" aria-labelledby="qr-title">
  <div class="dialog-head">
    <div class="min0"><h2 class="dialog-title" id="qr-title">${esc(t(locale, 'qr.title'))}</h2><p class="dialog-desc mono ellipsis" id="qr-url"></p></div>
    ${closeBtn(t(locale, 'common.close'))}
  </div>
  <div class="dialog-body"><div class="qr-box" id="qr-box"></div></div>
  <div class="dialog-foot">
    <button type="button" class="btn" id="qr-copy">${icon('copy')}<span>${esc(t(locale, 'common.copyLink'))}</span></button>
    <button type="button" class="btn btn-primary" id="qr-download">${esc(t(locale, 'qr.download'))}</button>
  </div>
</dialog>`;
}

/** Instrucciones para conectar CLI / Claude Code / claude.ai, en pestañas. */
export function connectTabs(locale: Locale, publicUrl: string): string {
  const u = esc(publicUrl);
  const ex = (k: string) => esc(t(locale, k));
  const tab = (id: string, label: string, selected = false) =>
    `<button type="button" role="tab" class="tab" id="ctab-${id}" aria-controls="cpanel-${id}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" data-tab="${id}">${esc(label)}</button>`;
  const copyBtn = `<button type="button" class="btn btn-ghost btn-icon btn-xs code-copy" aria-label="${esc(t(locale, 'common.copy'))}" title="${esc(t(locale, 'common.copy'))}">${icon('copy')}</button>`;
  return `<div class="tabs" role="tablist" aria-label="${esc(t(locale, 'connect.label'))}" id="connect-tabs">
    ${tab('cli', 'CLI', true)}${tab('claude-code', 'Claude Code')}${tab('claude-ai', 'claude.ai')}
  </div>
  <div class="tabpanel" role="tabpanel" id="cpanel-cli" aria-labelledby="ctab-cli">
    <p class="muted">${esc(t(locale, 'connect.cliInstall')).replace('{cli}', '<code>mirage</code>')}</p>
    <div class="code">${copyBtn}<pre><code>curl -fsSL ${u}/install.sh | sh
mirage login</code></pre></div>
    <p class="muted">${esc(t(locale, 'connect.cliPublish'))}</p>
    <div class="code">${copyBtn}<pre><code>mirage publish ./${ex('connect.exFolder')} --slug ${ex('connect.exSlug')}
mirage publish ./${ex('connect.exReport')}.md --expires 7d</code></pre></div>
  </div>
  <div class="tabpanel" role="tabpanel" id="cpanel-claude-code" aria-labelledby="ctab-claude-code" hidden>
    <p class="muted">${esc(t(locale, 'connect.claudeCode'))}</p>
    <div class="code">${copyBtn}<pre><code>claude mcp add -s user mirage -- mirage mcp</code></pre></div>
  </div>
  <div class="tabpanel" role="tabpanel" id="cpanel-claude-ai" aria-labelledby="ctab-claude-ai" hidden>
    <p class="muted">${esc(t(locale, 'connect.claudeAi'))}</p>
    <div class="code">${copyBtn}<pre><code>${u}/mcp/&lt;${ex('connect.exToken')}&gt;</code></pre></div>
    <p class="hint">${esc(t(locale, 'connect.claudeAiScope'))}</p>
  </div>`;
}
