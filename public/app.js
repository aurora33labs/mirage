/* Mirage — panel. Vanilla ES2020, sin dependencias (usa window.fflate en el dashboard). */
(() => {
  'use strict';

  let MAX_MB = 100;
  let MAX_BYTES = MAX_MB * 1024 * 1024;
  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
  const IGNORE_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
  const IGNORE_DIRS = new Set(['__MACOSX', '.git', 'node_modules']);
  const STORE_EXT = /\.(png|jpe?g|gif|webp|avif|zip|gz|br|mp4|webm|mov|mp3|m4a|ogg|woff2?|pdf)$/i;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ---------- utilidades ----------
  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function readData() {
    const el = document.getElementById('data');
    if (!el) return {};
    try { return JSON.parse(el.textContent || '{}') || {}; } catch { return {}; }
  }

  // ---------- i18n (diccionario embebido por el servidor en #i18n) ----------
  const I18N = (() => {
    const el = document.getElementById('i18n');
    try { return (el && JSON.parse(el.textContent || '{}')) || {}; } catch { return {}; }
  })();
  const LOCALE = I18N.locale || document.documentElement.lang || 'es';
  const MSG = I18N.messages || {};
  /** Traduce una clave "ui.*" (sin prefijo). Interpola {param}. Si falta, devuelve la clave. */
  function t(key, params) {
    const s = MSG[key];
    if (s === undefined) return key;
    return params ? s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m)) : s;
  }
  const pluralRules = typeof Intl !== 'undefined' && Intl.PluralRules ? new Intl.PluralRules(LOCALE) : null;
  /** Plural: "<base>.one" / "<base>.other"…; {count} se pasa siempre. */
  function tp(base, count, params) {
    const cat = pluralRules ? pluralRules.select(count) : (count === 1 ? 'one' : 'other');
    const key = MSG[`${base}.${cat}`] !== undefined ? `${base}.${cat}` : `${base}.other`;
    return t(key, { count: fmtNum(count), ...params });
  }
  function fmtNum(n) { try { return Number(n).toLocaleString(LOCALE); } catch { return String(n); } }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB'];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
    return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
  }

  function parseDate(s) {
    if (!s) return null;
    let str = String(s);
    // SQLite "YYYY-MM-DD HH:MM:SS" (UTC) → ISO
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str)) str = str.replace(' ', 'T') + 'Z';
    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d;
  }

  const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' }) : null;
  function relTime(s) {
    const d = parseDate(s);
    if (!d) return '—';
    const diff = (d.getTime() - Date.now()) / 1000;
    const abs = Math.abs(diff);
    if (abs < 45) return t('justNow');
    const steps = [[60, 'second', 1], [3600, 'minute', 60], [86400, 'hour', 3600], [604800, 'day', 86400], [2629800, 'week', 604800], [31557600, 'month', 2629800], [Infinity, 'year', 31557600]];
    for (const [limit, unit, div] of steps) {
      if (abs < limit) return rtf ? rtf.format(Math.round(diff / div), unit) : d.toLocaleString(LOCALE);
    }
    return d.toLocaleString(LOCALE);
  }
  function fullDate(s) {
    const d = parseDate(s);
    return d ? d.toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }) : '';
  }

  function slugify(name) {
    return String(name || '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/\.(html?|zip|md|markdown)$/i, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 63)
      .replace(/-+$/g, '');
  }

  // ---------- toasts ----------
  function toast(msg, type = 'ok', ms = 3500) {
    const box = document.getElementById('toasts');
    if (!box) { if (type === 'error') alert(msg); return; }
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.textContent = msg;
    box.appendChild(el);
    const t = setTimeout(close, type === 'error' ? Math.max(ms, 6000) : ms);
    el.addEventListener('click', () => { clearTimeout(t); close(); });
    function close() { el.classList.add('is-leaving'); setTimeout(() => el.remove(), 220); }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } finally { ta.remove(); }
    }
    toast(t('toast.copied'));
  }

  // ---------- API ----------
  async function api(method, path, body) {
    const opts = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(path, opts); } catch { throw new Error(t('err.network')); }
    let data = null;
    try { data = await res.json(); } catch { /* sin cuerpo JSON */ }
    if (res.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw new Error(t('err.session')); }
    if (!res.ok) {
      const err = new Error((data && data.error) || t('err.status', { status: res.status }));
      err.code = data && data.code; err.data = data; err.status = res.status;
      throw err;
    }
    return data || {};
  }

  // ---------- almacenamiento local (siempre en try/catch) ----------
  function lsGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
  function lsSet(key, value) { try { localStorage.setItem(key, value); } catch { /* sin almacenamiento */ } }
  function lsDel(key) { try { localStorage.removeItem(key); } catch { /* sin almacenamiento */ } }

  // ---------- iconos (fuente única: src/views/icons.ts → #icons) ----------
  const ICON_PATHS = (() => {
    const el = document.getElementById('icons');
    try { return (el && JSON.parse(el.textContent || '{}')) || {}; } catch { return {}; }
  })();
  function icon(name, size = 16) {
    return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ''}</svg>`;
  }

  // ---------- avatares (fuente única: src/views/avatars.ts → #avatars) ----------
  const AVATAR_DATA = (() => {
    const el = document.getElementById('avatars');
    try { return (el && JSON.parse(el.textContent || '{}')) || {}; } catch { return {}; }
  })();
  const AVATAR_LIST = Array.isArray(AVATAR_DATA.avatars) ? AVATAR_DATA.avatars : [];
  const AVATAR_COLORS = Array.isArray(AVATAR_DATA.colors) ? AVATAR_DATA.colors : [];
  /** Mismo hash que defaultAvatar() en avatars.ts: avatar determinista para quien no eligió. */
  function defaultAvatar(id) {
    let h = Math.imul((id | 0) ^ 0x9e3779b9, 0x85ebca6b);
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; h >>>= 0;
    return `${AVATAR_LIST[h % AVATAR_LIST.length].id}:${AVATAR_COLORS[(h >>> 8) % AVATAR_COLORS.length]}`;
  }
  function resolveAvatar(u) {
    const v = u && typeof u.avatar === 'string' ? u.avatar.split(':') : [];
    if (v.length === 2 && AVATAR_LIST.some((a) => a.id === v[0]) && AVATAR_COLORS.includes(v[1])) return { id: v[0], color: v[1] };
    const d = (AVATAR_LIST.length && AVATAR_COLORS.length ? defaultAvatar(u ? u.id : 0) : ':').split(':');
    return { id: d[0], color: d[1] };
  }
  function avatarHtml(u, size = 28) {
    const { id, color } = resolveAvatar(u);
    const def = AVATAR_LIST.find((a) => a.id === id);
    if (!def) return '';
    return `<span class="av" data-avc="${esc(color)}" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 40 40" width="${size}" height="${size}" fill="currentColor" focusable="false">${def.svg}</svg></span>`;
  }

  let uidSeq = 0;
  const uid = (p) => `${p}-${++uidSeq}`;
  const isTyping = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const anyModalOpen = () => !!document.querySelector('dialog[open]');

  // ---------- diálogos ----------
  function wireDialogClose(dialog) {
    $$('[data-close]', dialog).forEach((b) => b.addEventListener('click', () => {
      if (dialog.dataset.busy === '1') return;
      dialog.close('cancel');
    }));
    // Clic en el fondo (solo si el gesto empezó y terminó fuera del contenido)
    let downOnBackdrop = false;
    dialog.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === dialog; });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog && downOnBackdrop && dialog.dataset.busy !== '1') dialog.close('cancel');
      downOnBackdrop = false;
    });
    dialog.addEventListener('cancel', (e) => { if (dialog.dataset.busy === '1') e.preventDefault(); });
  }
  $$('dialog').forEach(wireDialogClose);

  function promptDialog({ title, desc = '', label, type = 'text', value = '', ok = t('ok'), minlength = 0 }) {
    const d = document.getElementById('prompt-dialog');
    if (!d) { const v = prompt(`${title}\n${label}`, value); return Promise.resolve(v); }
    $('#prompt-title', d).textContent = title;
    $('#prompt-desc', d).textContent = desc;
    $('#prompt-desc', d).hidden = !desc;
    $('#prompt-label', d).textContent = label;
    $('#prompt-ok', d).textContent = ok;
    const input = $('#prompt-input', d);
    input.type = type; input.value = value; input.minLength = minlength;
    input.autocomplete = type === 'password' ? 'new-password' : 'off';
    d.returnValue = '';
    d.showModal();
    input.focus();
    return new Promise((resolve) => {
      d.addEventListener('close', () => resolve(d.returnValue === 'ok' ? input.value : null), { once: true });
    });
  }

  /** Confirmación propia. `typeText`: el usuario debe escribir ese texto exacto para habilitar el botón. */
  function confirmDialog({ title, desc = '', confirm = t('ok'), danger = false, typeText = '' }) {
    const d = document.getElementById('confirm-dialog');
    if (!d) return Promise.resolve(window.confirm(`${title}\n\n${desc}`));
    const ok = $('#confirm-ok', d);
    const field = $('#confirm-type-field', d);
    const input = $('#confirm-type-input', d);
    $('#confirm-title', d).textContent = title;
    $('#confirm-desc', d).textContent = desc;
    ok.textContent = confirm;
    ok.className = `btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`;
    field.hidden = !typeText;
    input.value = '';
    input.oninput = null;
    ok.disabled = false;
    if (typeText) {
      $('#confirm-type-label', d).innerHTML = esc(t('typeToConfirm')).replace('{text}', `<code>${esc(typeText)}</code>`);
      ok.disabled = true;
      input.oninput = () => { ok.disabled = input.value.trim() !== typeText; };
    }
    d.returnValue = '';
    d.showModal();
    (typeText ? input : danger ? $('[data-close]', d) : ok).focus();
    return new Promise((resolve) => {
      d.addEventListener('close', () => resolve(d.returnValue === 'ok' && (!typeText || input.value.trim() === typeText)), { once: true });
    });
  }

  // ---------- menú (popover accesible) ----------
  // items: { text, icon?, onSelect?, href?, danger?, checked? (radio), disabled?, hint? }
  //        | { sep: true } | { label } | { head: { title, sub } } | { foot }
  let activeMenu = null;

  function closeMenu(returnFocus) {
    if (!activeMenu) return;
    const { pop, trigger, cleanup } = activeMenu;
    activeMenu = null;
    cleanup();
    pop.remove();
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus && trigger.isConnected) trigger.focus();
  }

  function placeMenu(pop, trigger, opts) {
    const r = trigger.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const m = 8, gap = 4;
    pop.style.maxHeight = '';
    if (opts.matchWidth) pop.style.minWidth = `${Math.round(r.width)}px`;
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let left = opts.align === 'end' ? r.right - w : r.left;
    left = Math.max(m, Math.min(left, vw - w - m));
    let top = r.bottom + gap;
    if (top + h > vh - m) {
      const above = r.top - gap - h;
      if (above >= m) top = above;
      else if (r.top > vh - r.bottom) { top = m; pop.style.maxHeight = `${Math.max(120, r.top - gap - m)}px`; }
      else pop.style.maxHeight = `${Math.max(120, vh - top - m)}px`;
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function openMenu(trigger, items, opts = {}) {
    closeMenu(false);
    if (!trigger.id) trigger.id = uid('mt');
    const pop = document.createElement('div');
    pop.className = 'menu-pop';
    pop.id = `${trigger.id}-menu`;
    pop.setAttribute('role', 'menu');
    pop.setAttribute('aria-labelledby', trigger.id);
    const actions = [];
    for (const it of items) {
      if (!it) continue;
      if (it.sep) { const s = document.createElement('div'); s.className = 'menu-sep'; s.setAttribute('role', 'separator'); pop.appendChild(s); continue; }
      if (it.label) { const l = document.createElement('div'); l.className = 'menu-label'; l.setAttribute('role', 'presentation'); l.textContent = it.label; pop.appendChild(l); continue; }
      if (it.head) { const hd = document.createElement('div'); hd.className = 'menu-head'; hd.setAttribute('role', 'presentation'); hd.innerHTML = `<strong>${esc(it.head.title)}</strong><span>${esc(it.head.sub || '')}</span>`; pop.appendChild(hd); continue; }
      if (it.foot) { const f = document.createElement('div'); f.className = 'menu-foot'; f.setAttribute('role', 'presentation'); f.textContent = it.foot; pop.appendChild(f); continue; }
      const el = document.createElement(it.href ? 'a' : 'button');
      if (it.href) { el.href = it.href; el.target = '_blank'; el.rel = 'noopener'; } else el.type = 'button';
      const radio = typeof it.checked === 'boolean';
      el.setAttribute('role', radio ? (it.multi ? 'menuitemcheckbox' : 'menuitemradio') : 'menuitem');
      if (radio) el.setAttribute('aria-checked', String(it.checked));
      el.tabIndex = -1;
      el.className = `menu-item${it.danger ? ' is-danger' : ''}`;
      if (it.lang) el.lang = it.lang;
      if (it.disabled) el.setAttribute('aria-disabled', 'true');
      el.innerHTML = `${it.icon ? icon(it.icon) : ''}${it.swatch ? `<span class="swatch tag-${esc(it.swatch)}" aria-hidden="true"></span>` : ''}<span>${esc(it.text)}</span>${it.hint ? `<span class="menu-hint">${esc(it.hint)}</span>` : ''}${radio ? `<span class="menu-check">${icon('check')}</span>` : ''}`;
      el._item = it;
      pop.appendChild(el);
      actions.push(el);
    }
    const host = trigger.closest('dialog[open]') || document.body;
    host.appendChild(pop);
    placeMenu(pop, trigger, opts);
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', pop.id);

    const enabled = () => actions.filter((a) => a.getAttribute('aria-disabled') !== 'true');
    const focusAt = (i) => { const list = enabled(); if (!list.length) return; list[(i + list.length) % list.length].focus(); };
    const checked = actions.find((a) => a.getAttribute('aria-checked') === 'true');
    if (opts.focusLast) focusAt(-1);
    else if (checked) checked.focus();
    else focusAt(0);

    function activate(el, e) {
      const it = el._item;
      if (!it || it.disabled) { if (e) e.preventDefault(); return; }
      if (it.href) { setTimeout(() => closeMenu(true), 0); return; } // deja que el navegador abra el enlace
      if (e) e.preventDefault();
      if (it.multi) {
        // Casilla: se marca/desmarca sin cerrar el menú
        el.setAttribute('aria-checked', String(el.getAttribute('aria-checked') !== 'true'));
        if (it.onSelect) it.onSelect();
        return;
      }
      closeMenu(true);
      if (it.onSelect) it.onSelect();
    }
    pop.addEventListener('click', (e) => {
      const el = e.target.closest('.menu-item');
      if (el) activate(el, e);
    });
    pop.addEventListener('keydown', (e) => {
      const list = enabled();
      const i = list.indexOf(document.activeElement);
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); focusAt(i + 1); break;
        case 'ArrowUp': e.preventDefault(); focusAt(i < 0 ? -1 : i - 1); break;
        case 'Home': case 'PageUp': e.preventDefault(); focusAt(0); break;
        case 'End': case 'PageDown': e.preventDefault(); focusAt(-1); break;
        case 'Escape': e.preventDefault(); e.stopPropagation(); closeMenu(true); break;
        case 'Tab': closeMenu(true); break; // sin preventDefault: el foco sigue desde el disparador
        case 'Enter': case ' ':
          if (document.activeElement && document.activeElement.classList.contains('menu-item')) {
            if (e.key === ' ' || document.activeElement.tagName !== 'A') { e.preventDefault(); if (document.activeElement.tagName === 'A') document.activeElement.click(); else activate(document.activeElement); }
          }
          break;
        default:
          // Salto por primera letra
          if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const k = e.key.toLowerCase();
            const start = i + 1;
            for (let n = 0; n < list.length; n++) {
              const el = list[(start + n) % list.length];
              if ((el.textContent || '').trim().toLowerCase().startsWith(k)) { el.focus(); break; }
            }
          }
      }
    });
    const onDown = (e) => { if (!pop.contains(e.target) && !trigger.contains(e.target)) closeMenu(false); };
    const onScroll = (e) => { if (!(e.target instanceof Node) || !pop.contains(e.target)) closeMenu(false); };
    const onResize = () => closeMenu(false);
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    activeMenu = {
      pop, trigger,
      cleanup() {
        document.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onResize);
      },
    };
  }

  function toggleMenu(trigger, getItems, opts = {}) {
    if (activeMenu && activeMenu.trigger === trigger) { closeMenu(false); return; }
    openMenu(trigger, getItems(), opts);
  }

  /** Conecta un botón fijo a un menú. getItems se evalúa en cada apertura. */
  function bindMenu(trigger, getItems, opts = {}) {
    if (!trigger) return;
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', () => toggleMenu(trigger, getItems, opts));
    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openMenu(trigger, getItems(), { ...opts, focusLast: e.key === 'ArrowUp' });
      }
    });
  }

  // ---------- pestañas accesibles ----------
  function wireTabs(tablist, onSelect) {
    if (!tablist) return null;
    const tabs = $$('[role=tab]', tablist);
    let current = (tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0]).dataset.tab;
    function select(tab, focus) {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const p = document.getElementById(t.getAttribute('aria-controls'));
        if (p) p.hidden = !on;
      });
      if (focus) tab.focus();
      current = tab.dataset.tab;
      if (onSelect) onSelect(current);
    }
    tablist.addEventListener('click', (e) => { const t = e.target.closest('[role=tab]'); if (t) select(t); });
    tablist.addEventListener('keydown', (e) => {
      const shown = tabs.filter((x) => !x.hidden); // p. ej. "Ajustes" oculto para un lector
      const i = shown.indexOf(document.activeElement);
      if (i < 0) return;
      let n = null;
      if (e.key === 'ArrowRight') n = (i + 1) % shown.length;
      else if (e.key === 'ArrowLeft') n = (i - 1 + shown.length) % shown.length;
      else if (e.key === 'Home') n = 0;
      else if (e.key === 'End') n = shown.length - 1;
      if (n === null) return;
      e.preventDefault();
      select(shown[n], true);
    });
    return {
      select(id, focus) { const t = tabs.find((x) => x.dataset.tab === id); if (t) select(t, focus); },
      get current() { return current; },
    };
  }

  // Botones "copiar" de bloques de código
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.code-copy');
    if (!b) return;
    const pre = b.closest('.code') && $('pre', b.closest('.code'));
    if (pre) copyText(pre.textContent.trim());
  });

  // ---------- tema ----------
  const THEME_KEY = 'mirage.theme';
  function getTheme() { const t = lsGet(THEME_KEY); return t === 'light' || t === 'dark' ? t : 'system'; }
  function setTheme(t) {
    if (t === 'light' || t === 'dark') { lsSet(THEME_KEY, t); document.documentElement.setAttribute('data-theme', t); }
    else { lsDel(THEME_KEY); document.documentElement.removeAttribute('data-theme'); }
  }
  window.addEventListener('storage', (e) => { if (e.key === THEME_KEY) setTheme(getTheme()); });
  /** Idioma de la cuenta (null = automático): se guarda y recarga la página. */
  async function setLocale(l) {
    if ((I18N.pref || null) === l) return;
    try { await api('PATCH', '/api/me', { locale: l }); location.reload(); } catch (e) { toast(e.message, 'error'); }
  }

  // ---------- shell: navegación lateral y menú de cuenta ----------
  function initShell() {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;
    const toggle = document.getElementById('nav-toggle');
    const backdrop = document.getElementById('sb-backdrop');
    const isDrawer = () => window.matchMedia('(max-width: 859px)').matches;
    function openNav() {
      sidebar.classList.add('is-open');
      backdrop.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      const first = $('.nav-item[aria-current]', sidebar) || $('.nav-item', sidebar);
      if (first) first.focus();
    }
    function closeNav(focus = true) {
      if (!sidebar.classList.contains('is-open')) return;
      sidebar.classList.remove('is-open');
      backdrop.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      if (focus && isDrawer()) toggle.focus();
    }
    toggle.addEventListener('click', () => (sidebar.classList.contains('is-open') ? closeNav() : openNav()));
    $('#nav-close').addEventListener('click', () => closeNav());
    backdrop.addEventListener('click', () => closeNav(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && sidebar.classList.contains('is-open') && !activeMenu) closeNav();
    });
    window.addEventListener('resize', () => { if (!isDrawer()) closeNav(false); });

    const supBtn = document.getElementById('support-btn');
    const supDlg = document.getElementById('support-dialog');
    if (supBtn && supDlg) {
      const frame = document.getElementById('support-frame');
      supBtn.addEventListener('click', () => {
        if (frame.getAttribute('src') === 'about:blank') frame.src = frame.dataset.src;
        supDlg.showModal();
      });
      $$('[data-close]', supDlg).forEach((b) => b.addEventListener('click', () => supDlg.close()));
      supDlg.addEventListener('click', (e) => { if (e.target === supDlg) supDlg.close(); });
    }

    initSidebar();

    const acc = document.getElementById('account-btn');
    const logout = document.getElementById('logout-form');
    bindMenu(acc, () => {
      const th = getTheme();
      return [
        { head: { title: acc.dataset.email, sub: acc.dataset.role } },
        { sep: true },
        { text: t('settings.profile'), icon: 'user', onSelect: () => { location.href = '/settings'; } },
        { text: t('settings.preferences'), icon: 'monitor', onSelect: () => { location.href = '/settings/preferences'; } },
        { text: t('settings.tokens'), icon: 'key', onSelect: () => { location.href = '/settings/tokens'; } },
        { sep: true },
        { label: t('theme') },
        { text: t('theme.system'), icon: 'monitor', checked: th === 'system', onSelect: () => setTheme('system') },
        { text: t('theme.light'), icon: 'sun', checked: th === 'light', onSelect: () => setTheme('light') },
        { text: t('theme.dark'), icon: 'moon', checked: th === 'dark', onSelect: () => setTheme('dark') },
        { sep: true },
        { text: t('signOut'), icon: 'logout', onSelect: async () => {
          const ok = await confirmDialog({ title: t('signOutConfirm.title'), desc: t('signOutConfirm.desc'), confirm: t('signOut') });
          if (ok) logout.submit();
        } },
        { sep: true },
        { foot: `${acc.dataset.app || 'Mirage'} v${acc.dataset.version || ''}` },
      ];
    }, { matchWidth: true });
  }

  // ---------- barra lateral: espacios, vistas y «Nuevo sitio» ----------
  // <aside data-space>: "~" = Personal, "<ws>" = un workspace, "" = página sin espacio (ajustes, admin) o workspace
  // desconocido. Fuera del dashboard, los enlaces de «Nuevo sitio», búsqueda y vistas apuntan al último espacio visitado.
  const SPACE_KEY = 'mirage.space';
  /** Mismo formato que dashHref() en src/views/html.ts. */
  function dashHref(slug, filter = '') {
    const p = new URLSearchParams();
    if (slug) p.set('workspace', slug);
    if (filter) p.set('filter', filter);
    const q = p.toString();
    return q ? `/?${q}` : '/';
  }
  function sidebarSpaces() {
    try { return JSON.parse((document.getElementById('spaces') || {}).textContent || '[]') || []; } catch { return []; }
  }
  /** Espacio al que apuntan las acciones globales: el actual en el dashboard; si no, el último visitado. */
  function currentSpace() {
    const sb = document.getElementById('sidebar');
    const cur = sb ? sb.dataset.space : '';
    if (cur === '~') return '';
    if (cur) return cur;
    const last = lsGet(SPACE_KEY) || '';
    return sidebarSpaces().some((w) => w.slug === last) ? last : '';
  }

  // ----- iconos de workspace (fuente única: src/views/wsicons.ts → #wsicons) -----
  const WSICON_DATA = (() => { try { return JSON.parse((document.getElementById('wsicons') || {}).textContent || '{}') || {}; } catch { return {}; } })();
  const WSICONS = WSICON_DATA.icons || {};
  const WSICON_IDS = Object.keys(WSICONS);
  const WSICON_COLORS = Array.isArray(WSICON_DATA.colors) ? WSICON_DATA.colors : [];
  /** Mismo FNV-1a que defaultWsIcon() en wsicons.ts. */
  function defaultWsIcon(slug) {
    let h = 0x811c9dc5;
    for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 0x01000193);
    h >>>= 0;
    return `${WSICON_IDS[h % WSICON_IDS.length]}:${WSICON_COLORS[(h >>> 8) % WSICON_COLORS.length]}`;
  }
  function resolveWsIcon(w) {
    const v = w && typeof w.icon === 'string' ? w.icon.split(':') : [];
    if (v.length === 2 && WSICONS[v[0]] && WSICON_COLORS.includes(v[1])) return { id: v[0], color: v[1] };
    const [id, color] = defaultWsIcon((w && w.slug) || '').split(':');
    return { id, color };
  }
  function wsIconHtml(w, size = 20) {
    const { id, color } = resolveWsIcon(w);
    const s = Math.round(size * 0.66);
    return `<span class="av ws-ic" data-avc="${esc(color)}" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false">${WSICONS[id] || ''}</svg></span>`;
  }

  // ----- crear / editar un workspace (solo admin; diálogo global #ws-dialog de la barra lateral) -----
  let wsFormState = null;
  function openWsForm(w, opts = {}) {
    const dlg = document.getElementById('ws-dialog');
    if (!dlg) return;
    const f = $('#ws-form', dlg);
    if (!wsFormState) wsFormState = wireWsForm(dlg, f);
    wsFormState.open(w || null, opts);
  }
  function wireWsForm(dlg, f) {
    const st = { editing: null, slugTouched: false, iconTouched: false, onSaved: null };
    const preview = $('#ws-preview', dlg);
    const val = () => {
      const a = $('input[name=wsicon]:checked', f), c = $('input[name=wscolor]:checked', f);
      return a && c ? `${a.value}:${c.value}` : null;
    };
    function setIcon(v) {
      const { id, color } = resolveWsIcon({ slug: '', icon: v });
      $$('input[name=wsicon]', f).forEach((r) => { r.checked = r.value === id; });
      $$('input[name=wscolor]', f).forEach((r) => { r.checked = r.value === color; });
      paint();
    }
    function paint() {
      const v = val();
      const color = v ? v.split(':')[1] : 'violet';
      $$('.ws-opt .av', f).forEach((el) => el.setAttribute('data-avc', color));
      if (preview) preview.innerHTML = wsIconHtml({ slug: f.slug.value, icon: v }, 40);
    }
    f.addEventListener('change', (e) => {
      if (e.target.name === 'wsicon' || e.target.name === 'wscolor') { st.iconTouched = true; paint(); }
    });
    f.name.addEventListener('input', () => {
      if (!st.slugTouched) f.slug.value = slugify(f.name.value);
      if (!st.iconTouched && !st.editing) setIcon(defaultWsIcon(f.slug.value));
    });
    f.slug.addEventListener('input', () => {
      st.slugTouched = true;
      const cleaned = f.slug.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);
      if (cleaned !== f.slug.value) f.slug.value = cleaned;
      if (!st.iconTouched && !st.editing) setIcon(defaultWsIcon(f.slug.value));
    });
    $$('[data-close]', dlg).forEach((b) => b.addEventListener('click', () => dlg.close()));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      f.slug.value = f.slug.value.replace(/^-+|-+$/g, '');
      if (!f.reportValidity()) return;
      const body = { name: f.name.value.trim(), slug: f.slug.value.trim() };
      // El icono solo se guarda si se eligió (si no, el automático sigue al slug)
      if (st.iconTouched || (st.editing && st.editing.icon)) body.icon = val();
      const btn = $('#ws-submit', dlg);
      btn.disabled = true;
      try {
        const w = st.editing;
        if (w) {
          await api('PATCH', `/api/workspaces/${encodeURIComponent(w.slug)}`, body);
          toast(t('ws.toast.updated'));
        } else {
          await api('POST', '/api/workspaces', body);
          toast(t('ws.toast.created', { name: body.name }));
        }
        dlg.close();
        if (st.onSaved) st.onSaved({ created: !w, slug: body.slug, prev: w });
        // La barra lateral la pinta el servidor: un workspace nuevo se abre; uno editado se ve al recargar
        else if (!w) location.href = dashHref(body.slug);
        else if (document.body.dataset.page === 'dashboard' && currentSpace() === w.slug && body.slug !== w.slug) location.href = dashHref(body.slug);
        else location.reload();
      } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
    });
    return {
      open(w, opts) {
        st.editing = w;
        st.onSaved = opts.onSaved || null;
        st.slugTouched = !!w;
        st.iconTouched = false;
        f.reset();
        $('#ws-dialog-title', dlg).textContent = w ? t('ws.form.titleRename', { name: w.name }) : t('ws.form.titleNew');
        $('#ws-dialog-desc', dlg).hidden = !!w;
        $('#ws-rename-warn', dlg).hidden = !w;
        $('#ws-submit', dlg).textContent = w ? t('ws.form.save') : t('ws.form.create');
        f.name.value = w ? w.name : '';
        f.slug.value = w ? w.slug : '';
        setIcon(w ? (w.icon || defaultWsIcon(w.slug)) : defaultWsIcon(''));
        dlg.showModal();
        f.name.focus();
      },
    };
  }

  /** Vista activa y contadores (los da la lista de sitios del dashboard). */
  function syncSidebarViews(filter, counts) {
    const sb = document.getElementById('sidebar');
    if (!sb) return;
    const isView = $$('[data-view]', sb).some((a) => a.dataset.view === filter);
    $$('[data-view]', sb).forEach((a) => {
      if (a.dataset.view === filter) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    // Dentro de una vista, el espacio queda marcado como "contexto" (no como página actual)
    const sp = $('.space-link[aria-current]', sb);
    if (sp) sp.setAttribute('aria-current', isView ? 'true' : 'page');
    if (counts) $$('[data-count]', sb).forEach((el) => { const n = counts[el.dataset.count]; el.textContent = n ? fmtNum(n) : ''; });
  }

  function initSidebar() {
    const sb = document.getElementById('sidebar');
    if (!sb) return;
    const spaces = sidebarSpaces();
    const isAdmin = !!document.getElementById('sb-new-ws');
    const onDash = document.body.dataset.page === 'dashboard';
    const cur = sb.dataset.space;
    if (onDash && cur) lsSet(SPACE_KEY, cur === '~' ? '' : cur);
    const slug = currentSpace();
    if (!onDash) {
      // Enlaces que dependen del espacio: al último visitado
      $$('.js-new-site').forEach((a) => { a.href = `${dashHref(slug)}#new`; });
      $$('.js-search').forEach((a) => { a.href = `${dashHref(slug)}#search`; });
      $$('[data-view]', sb).forEach((a) => { a.href = dashHref(slug, a.dataset.view); });
    }
    // La papelera solo existe para quien puede borrar en ese espacio (Personal: siempre)
    const w = slug ? spaces.find((x) => x.slug === slug) : null;
    const rank = slug ? (ROLE_RANK[w && w.role] || 0) : 3;
    $$('[data-needs="owner"]', sb).forEach((li) => { li.hidden = rank < 3; });

    const base = location.origin;
    const spaceItems = (x) => [
      { text: t('ws.menu.members'), icon: 'users', onSelect: () => openMembers(x, { manage: isAdmin }) },
      { text: t('ws.menu.copyUrl'), icon: 'copy', onSelect: () => copyText(`${base}/s/${x.slug}/`) },
      { text: t('stats.menu'), icon: 'chart', onSelect: () => { location.href = `/stats?workspace=${encodeURIComponent(x.slug)}`; } },
      ...(isAdmin ? [
        { text: t('invite.toWs'), icon: 'mail', onSelect: () => openInvite({ workspace: x.slug }) },
        { sep: true },
        { text: t('ws.menu.settings'), icon: 'settings', onSelect: () => openWsForm(x) },
        { text: t('ws.menu.manage'), icon: 'shield', onSelect: () => { location.href = '/admin#workspaces'; } },
      ] : []),
    ];
    const spaceOf = (b) => spaces.find((x) => x.slug === b.dataset.ws);
    sb.addEventListener('click', (e) => {
      const b = e.target.closest('.space-more');
      if (!b) return;
      const x = spaceOf(b);
      if (x) toggleMenu(b, () => spaceItems(x), { align: 'end' });
    });
    sb.addEventListener('keydown', (e) => {
      const b = e.target.closest('.space-more');
      if (!b || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      const x = spaceOf(b);
      if (!x) return;
      e.preventDefault();
      openMenu(b, spaceItems(x), { align: 'end', focusLast: e.key === 'ArrowUp' });
    });
    const nw = document.getElementById('sb-new-ws');
    if (nw) nw.addEventListener('click', () => openWsForm(null));

    // Fuera del dashboard, «n» lleva a crear un sitio en el último espacio
    if (!onDash) {
      document.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(document.activeElement) || anyModalOpen() || activeMenu) return;
        if (e.key === 'n' || e.key === 'N') { e.preventDefault(); location.href = `${dashHref(slug)}#new`; }
      });
    }
  }

  // ---------- uso de almacenamiento (medidor en la barra lateral) ----------
  /** Texto "120 MB de 500 MB · 6 sitios" (o "120 MB · 6 sitios" si no hay cuota). */
  function usageText(u) {
    const size = u.quota_bytes ? t('usage.of', { used: fmtBytes(u.bytes), limit: fmtBytes(u.quota_bytes) }) : fmtBytes(u.bytes);
    const sites = u.max_sites ? t('usage.sitesOf', { count: fmtNum(u.sites), max: fmtNum(u.max_sites) }) : tp('usage.sites', u.sites);
    return { size, sites };
  }
  function renderUsage(u) {
    const foot = document.querySelector('.sb-foot');
    if (!foot || !u) return;
    let el = document.getElementById('usage-meter');
    if (!el) {
      el = document.createElement('div');
      el.id = 'usage-meter';
      el.className = 'usage';
      foot.insertBefore(el, foot.firstChild);
    }
    const { size, sites } = usageText(u);
    const pct = u.quota_bytes ? Math.min(100, (u.bytes / u.quota_bytes) * 100) : null;
    const sitesPct = u.max_sites ? Math.min(100, (u.sites / u.max_sites) * 100) : null;
    const warn = (pct !== null && pct > 90) || (sitesPct !== null && sitesPct >= 100);
    el.classList.toggle('is-warn', warn);
    el.title = t('usage.title');
    el.innerHTML = `<div class="usage-text"><span class="usage-size">${esc(size)}</span><span class="sep" aria-hidden="true">·</span><span class="usage-sites">${esc(sites)}</span></div>${
      pct !== null ? `<div class="usage-bar" role="meter" aria-label="${esc(t('usage.label'))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}" aria-valuetext="${esc(size)}"><div class="usage-fill" style="width:${pct.toFixed(1)}%"></div></div>` : ''}`;
  }
  async function refreshUsage() {
    if (!document.querySelector('.sb-foot')) return;
    try {
      const r = await api('GET', '/api/me');
      renderUsage(r.usage);
      const pc = document.getElementById('count-personal');
      if (pc && r.usage) pc.textContent = r.usage.sites ? fmtNum(r.usage.sites) : '';
    } catch { /* el medidor es opcional */ }
  }

  /** Descarga el .zip del sitio (o de la versión n) con la cookie de sesión. */
  function downloadZip(slug, n) {
    const a = document.createElement('a');
    a.href = `/api/sites/${encodeURIComponent(slug)}/download${n ? `?v=${encodeURIComponent(n)}` : ''}`;
    a.download = '';
    document.body.appendChild(a); a.click(); a.remove();
  }

  /** Crea (una vez) un <dialog> a partir de HTML y le conecta el cierre. */
  function ensureDialog(id, cls, inner) {
    let d = document.getElementById(id);
    if (d) return d;
    d = document.createElement('dialog');
    d.id = id;
    d.className = cls;
    d.setAttribute('aria-labelledby', `${id}-title`);
    d.innerHTML = inner;
    document.body.appendChild(d);
    wireDialogClose(d);
    return d;
  }
  const dlgClose = () => `<button type="button" class="btn btn-ghost btn-icon" data-close aria-label="${esc(t('dlg.close'))}">${icon('x')}</button>`;

  // Fecha local para <input type="datetime-local"> (YYYY-MM-DDTHH:MM)
  const pad2 = (n) => String(n).padStart(2, '0');
  const toLocalInput = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const YEAR_MS = 365 * 86400 * 1000;

  /** Diálogo "Fecha personalizada": resuelve con la fecha ISO elegida o null. */
  function pickExpiryDate(s) {
    const d = ensureDialog('extend-dialog', 'dialog dialog-sm', `<form class="dialog-form" novalidate>
  <div class="dialog-head"><div class="min0"><h2 class="dialog-title" id="extend-dialog-title">${esc(t('extend.title'))}</h2><p class="dialog-desc" id="extend-desc"></p></div>${dlgClose()}</div>
  <div class="dialog-body">
    <label class="field"><span>${esc(t('extend.field'))}</span><input type="datetime-local" name="at" id="extend-at" required step="60" aria-describedby="extend-hint extend-error"></label>
    <p class="hint" id="extend-hint"></p>
    <p class="form-error" id="extend-error" role="alert" hidden></p>
  </div>
  <div class="dialog-foot"><button type="button" class="btn" data-close>${esc(t('dlg.cancel'))}</button><button type="submit" class="btn btn-primary">${esc(t('extend.save'))}</button></div>
</form>`);
    const form = $('form', d);
    const input = $('#extend-at', d);
    const errEl = $('#extend-error', d);
    const now = new Date();
    now.setSeconds(0, 0);
    const min = new Date(now.getTime() + 60000);
    const max = new Date(Date.now() + YEAR_MS);
    const cur = parseDate(s.expires_at);
    const initial = cur && cur > min && cur < max ? cur : new Date(now.getTime() + 7 * 86400000);
    $('#extend-desc', d).textContent = t('extend.desc', { slug: s.slug });
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* sin Intl */ }
    $('#extend-hint', d).textContent = t('extend.hint', { tz: tz || 'UTC' });
    input.min = toLocalInput(min);
    input.max = toLocalInput(max);
    input.value = toLocalInput(initial);
    errEl.hidden = true;
    d.returnValue = '';
    d.showModal();
    input.focus();
    return new Promise((resolve) => {
      function onSubmit(e) {
        e.preventDefault();
        const at = input.value ? new Date(input.value) : null; // sin zona = hora local
        if (!at || isNaN(at.getTime()) || at.getTime() <= Date.now() || at.getTime() > Date.now() + YEAR_MS) {
          errEl.textContent = t('extend.invalid');
          errEl.hidden = false;
          input.focus();
          return;
        }
        d.returnValue = 'ok';
        d.close('ok');
        resolve(at.toISOString());
      }
      form.addEventListener('submit', onSubmit);
      d.addEventListener('close', () => {
        form.removeEventListener('submit', onSubmit);
        if (d.returnValue !== 'ok') resolve(null);
      }, { once: true });
    });
  }

  // ---------- utilidades de sitios ----------
  /** Duración corta: "45 min", "3 h", "2 d" (según el idioma). */
  function shortDur(sec) {
    sec = Math.max(0, sec);
    if (sec < 3570) return t('dur.min', { n: Math.max(1, Math.round(sec / 60)) });
    if (sec < 86400 * 2) return t('dur.h', { n: Math.round(sec / 3600) });
    return t('dur.d', { n: Math.round(sec / 86400) });
  }

  function expiryInfo(s) {
    const d = parseDate(s.expires_at);
    if (!d) return null;
    const left = (d.getTime() - Date.now()) / 1000;
    return { date: d, left, expired: left <= 0 };
  }
  const isExpired = (s) => { const ex = expiryInfo(s); return !!ex && ex.expired; };
  const isSoon = (s) => { const ex = expiryInfo(s); return !!ex && !ex.expired && ex.left < 86400; };

  const encPath = (p) => String(p).split('/').map(encodeURIComponent).join('/');
  /** Ruta pública de un sitio: "equipo/demo" → "equipo/demo" (cada segmento codificado, la "/" se conserva).
   *  Las URLs de la API, en cambio, llevan la referencia entera con encodeURIComponent (equipo%2Fdemo). */
  const sitePath = (slug) => encPath(slug);
  /** Nombre del sitio sin el prefijo del workspace. */
  const siteName = (s) => (s && s.name) || String((s && s.slug) || '').split('/').pop();
  /** Nombre de archivo seguro a partir de una referencia (para el QR descargado). */
  const fileSafe = (slug) => String(slug || 'mirage').replace(/\//g, '-');

  // ---------- workspaces: roles ----------
  const ROLE_RANK = { viewer: 1, editor: 2, owner: 3, admin: 3 };
  const roleLabel = (r) => t(`ws.role.${r || 'viewer'}`);

  // QR (dialog compartido)
  function openQr(url, name) {
    const d = document.getElementById('qr-dialog');
    if (!d) return;
    if (!window.MirageQR) { toast(t('qr.loadFailed'), 'error'); return; }
    try {
      $('#qr-box', d).innerHTML = window.MirageQR.svg(url, { label: t('qr.label', { url }) });
    } catch (e) { toast(e.message, 'error'); return; }
    $('#qr-url', d).textContent = url;
    d.dataset.url = url;
    d.dataset.name = name || 'mirage';
    d.showModal();
    $('#qr-download', d).focus();
  }
  (function wireQr() {
    const d = document.getElementById('qr-dialog');
    if (!d) return;
    $('#qr-copy', d).addEventListener('click', () => copyText(d.dataset.url || ''));
    $('#qr-download', d).addEventListener('click', () => {
      const canvas = document.createElement('canvas');
      window.MirageQR.toCanvas(d.dataset.url || '', canvas, { scale: 12 });
      canvas.toBlob((blob) => {
        if (!blob) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `qr-${d.dataset.name}.png`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }, 'image/png');
    });
  })();

  // ---------- lista de sitios (dashboard + admin) ----------
  const FILTERS = { all: t('filter.all'), public: t('filter.public'), password: t('filter.password'), soon: t('filter.soon'), expired: t('filter.expired'), trash: t('filter.trash') };
  const SORTS = { recent: t('sort.recent'), name: t('sort.name'), views: t('sort.views'), size: t('sort.size') };
  const VIEWS = ['list', 'cards'];
  const FILTER_FN = {
    all: () => true,
    public: (s) => s.visibility !== 'password',
    password: (s) => s.visibility === 'password',
    soon: isSoon,
    expired: isExpired,
    trash: () => false, // la papelera es una vista aparte (renderTrash)
  };
  const SORT_FN = {
    recent: (a, b) => ((parseDate(a.updated_at) || 0) - (parseDate(b.updated_at) || 0)),
    name: (a, b) => String(a.title || a.slug).localeCompare(String(b.title || b.slug), LOCALE, { sensitivity: 'base' }),
    views: (a, b) => (Number(a.views) || 0) - (Number(b.views) || 0),
    size: (a, b) => (Number(a.size) || 0) - (Number(b.size) || 0),
  };
  const defaultDir = (sort) => (sort === 'name' ? 'asc' : 'desc');
  const TAG_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'];
  const tagKey = (name) => String(name || '').toLowerCase();
  /** Chips de etiquetas (máx. `max` y «+N» con el resto en el título). */
  function tagChipsHtml(tags, max = 3) {
    if (!Array.isArray(tags) || !tags.length) return '';
    const shown = tags.slice(0, max);
    const rest = tags.slice(max);
    return `<span class="tag-chips cell-tags" aria-label="${esc(t('tags.aria', { list: tags.map((x) => x.name).join(', ') }))}">${shown
      .map((x) => `<span class="tag tag-${esc(TAG_COLORS.includes(x.color) ? x.color : 'gray')}" aria-hidden="true"><span>${esc(x.name)}</span></span>`)
      .join('')}${rest.length ? `<span class="tag tag-more" aria-hidden="true" title="${esc(rest.map((x) => x.name).join(', '))}">+${rest.length}</span>` : ''}</span>`;
  }
  /** Nota en una línea (el texto completo en el título). */
  const noteLineHtml = (s) => (s.note ? `<span class="cell-note" title="${esc(s.note)}">${esc(s.note.replace(/\s+/g, ' '))}</span>` : '');
  const THUMB_W = 1280;

  function makeSitesList({ data, mode, publisher, onNew }) {
    const viewEl = document.getElementById('sites-view');
    const qEl = document.getElementById('sites-q');
    const countEl = document.getElementById('sites-count');
    const user = data.user || {};
    const isAdmin = user.role === 'admin';
    const showOwner = mode === 'admin';
    const base = (data.publicUrl || location.origin).replace(/\/+$/, '');
    let all = Array.isArray(data.sites) ? data.sites : [];
    const users = Array.isArray(data.users) ? data.users : [];

    const siteUrl = (slug) => `${base}/s/${sitePath(slug)}/`;
    // Espacio actual del dashboard: null = Personal; "<ws>" = un workspace (puede no existir o ser ajeno)
    const wsList = () => (Array.isArray(data.workspaces) ? data.workspaces : []);
    const space = mode === 'dashboard' ? (data.workspace || null) : null;
    const spaceKnown = !space || wsList().some((w) => w.slug === space);
    // Rol en el espacio actual (lo calcula el servidor; admin sin ser miembro = "admin")
    const spaceRole = mode === 'dashboard' ? (data.role || null) : 'admin';
    const canTrash = (ROLE_RANK[spaceRole] || 0) >= 3;
    /** Nivel sobre un sitio: 0 nada, 1 ver, 2 editar (publicar, ajustes, rollback, renombrar), 3 borrar/papelera/mover. */
    function level(s) {
      if (isAdmin) return 3;
      if (!s.workspace) return s.owner_id === user.id ? 3 : 0;
      const w = wsList().find((x) => x.slug === s.workspace.slug);
      return (w && ROLE_RANK[w.role]) || 0;
    }
    const canEdit = (s) => level(s) >= 2;
    const canDelete = (s) => level(s) >= 3;
    const visible = () => (mode !== 'dashboard' ? all
      : space ? all.filter((s) => s.workspace && s.workspace.slug === space)
        : all.filter((s) => !s.workspace && s.owner_id === user.id));
    const find = (slug) => all.find((s) => s.slug === slug);

    // ----- estado (querystring > localStorage > por defecto) -----
    const LS_KEY = `mirage.sites.${mode}`;
    const state = { view: 'list', sort: 'recent', dir: 'desc', filter: 'all', owner: '', tags: [] };
    try { Object.assign(state, JSON.parse(lsGet(LS_KEY) || '{}')); } catch { /* ignora */ }
    // En el dashboard el filtro es navegación (vistas de la barra lateral): solo viene de la URL
    if (mode === 'dashboard') state.filter = 'all';
    const qs = new URLSearchParams(location.search);
    for (const k of ['view', 'sort', 'dir', 'filter', 'owner']) if (qs.has(k)) state[k] = qs.get(k);
    if (!VIEWS.includes(state.view)) state.view = 'list';
    if (!SORTS[state.sort]) state.sort = 'recent';
    if (state.dir !== 'asc' && state.dir !== 'desc') state.dir = defaultDir(state.sort);
    if (!FILTERS[state.filter] || (state.filter === 'trash' && !canTrash)) state.filter = 'all';
    if (!showOwner) state.owner = '';
    state.owner = String(state.owner || '');
    // Etiquetas: solo desde la URL (cada espacio tiene las suyas)
    state.tags = (qs.get('tags') || '').split(',').map((x) => tagKey(x.trim())).filter(Boolean);

    function persist() {
      const { view, sort, dir, filter, owner } = state;
      lsSet(LS_KEY, JSON.stringify({ view, sort, dir, owner, ...(mode === 'dashboard' ? {} : { filter }) }));
      const p = new URLSearchParams(location.search);
      const set = (k, v, def) => { if (v && v !== def) p.set(k, v); else p.delete(k); };
      set('view', view, 'list'); set('sort', sort, 'recent'); set('dir', dir, defaultDir(sort)); set('filter', filter, 'all'); set('owner', owner, '');
      set('tags', state.tags.join(','), '');
      const q = p.toString();
      try { history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`); } catch { /* ignora */ }
    }

    // ----- toolbar -----
    const filterBtn = document.getElementById('sites-filter-btn');
    const sortBtn = document.getElementById('sites-sort-btn');
    const ownerBtn = document.getElementById('sites-owner-btn');
    function syncToolbar() {
      const nTags = state.tags.length;
      const tagLabel = !nTags ? '' : nTags === 1 ? (tagsIn(visible()).find((x) => tagKey(x.name) === state.tags[0]) || { name: state.tags[0] }).name : t('tags.filterN', { count: nTags });
      const fLabel = state.filter === 'all' && tagLabel ? tagLabel : tagLabel ? `${FILTERS[state.filter]} · ${tagLabel}` : FILTERS[state.filter];
      $('#sites-filter-label').textContent = fLabel;
      filterBtn.classList.toggle('is-active', state.filter !== 'all' || !!nTags);
      filterBtn.setAttribute('aria-label', t('filter.aria', { label: fLabel }));
      $('#sites-sort-label').textContent = SORTS[state.sort];
      sortBtn.setAttribute('aria-label', t('sort.aria', { label: SORTS[state.sort], dir: t(state.dir === 'asc' ? 'sort.ascLower' : 'sort.descLower') }));
      if (ownerBtn) {
        const u = users.find((x) => String(x.id) === state.owner);
        const w = state.owner.startsWith('ws:') ? wsList().find((x) => `ws:${x.slug}` === state.owner) : null;
        const label = u ? u.email : w ? w.name : '';
        $('#sites-owner-label').textContent = label || t('owner.all');
        ownerBtn.classList.toggle('is-active', !!label);
        ownerBtn.setAttribute('aria-label', t('owner.aria', { owner: label || t('owner.allLower') }));
      }
      $$('.seg-btn[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
    }
    function setState(patch) { Object.assign(state, patch); persist(); syncToolbar(); render(); }

    /** Etiquetas de una lista de sitios (unidas por nombre sin distinguir mayúsculas), con cuántos la llevan. */
    function tagsIn(list) {
      const m = new Map();
      for (const s of list) for (const x of s.tags || []) {
        const k = tagKey(x.name);
        const cur = m.get(k);
        if (cur) cur.count++; else m.set(k, { name: x.name, color: x.color, count: 1 });
      }
      return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, LOCALE, { sensitivity: 'base' }));
    }
    const tagOk = (s) => !state.tags.length || (s.tags || []).some((x) => state.tags.includes(tagKey(x.name)));
    function toggleTag(k) {
      const tags = state.tags.includes(k) ? state.tags.filter((x) => x !== k) : [...state.tags, k];
      setState({ tags, ...(state.filter === 'trash' ? { filter: 'all' } : {}) });
    }
    bindMenu(filterBtn, () => {
      const vis = visible();
      const tags = tagsIn(vis);
      // Etiquetas marcadas que ya no lleva ningún sitio: se muestran para poder quitarlas
      for (const k of state.tags) if (!tags.some((x) => tagKey(x.name) === k)) tags.push({ name: k, color: 'gray', count: 0 });
      return [
        ...Object.keys(FILTERS).filter((k) => k !== 'trash' || canTrash).flatMap((k) => [
          k === 'trash' ? { sep: true } : null,
          {
            text: FILTERS[k], checked: state.filter === k, icon: k === 'trash' ? 'trash' : undefined,
            hint: k === 'trash' ? (trash ? String(trashVisible().length) : '') : String(vis.filter(FILTER_FN[k]).length),
            onSelect: () => setState({ filter: k }),
          },
        ]),
        ...(tags.length ? [{ sep: true }, { label: t('tags.label') }] : []),
        ...tags.map((x) => ({
          text: x.name, swatch: x.color, multi: true, checked: state.tags.includes(tagKey(x.name)), hint: String(x.count),
          onSelect: () => toggleTag(tagKey(x.name)),
        })),
        ...(state.tags.length ? [{ text: t('tags.clearFilter'), icon: 'x', onSelect: () => setState({ tags: [] }) }] : []),
      ];
    });
    bindMenu(sortBtn, () => [
      { label: t('sort.by') },
      ...Object.keys(SORTS).map((k) => ({ text: SORTS[k], checked: state.sort === k, onSelect: () => setState({ sort: k, dir: defaultDir(k) }) })),
      { sep: true },
      { text: t('sort.asc'), icon: 'arrowUp', checked: state.dir === 'asc', onSelect: () => setState({ dir: 'asc' }) },
      { text: t('sort.desc'), icon: 'arrowDown', checked: state.dir === 'desc', onSelect: () => setState({ dir: 'desc' }) },
    ]);
    if (ownerBtn) {
      bindMenu(ownerBtn, () => {
        const counts = {};
        all.forEach((s) => {
          const k = s.workspace ? `ws:${s.workspace.slug}` : String(s.owner_id);
          counts[k] = (counts[k] || 0) + 1;
        });
        const spaces = wsList();
        return [
          { text: t('owner.all'), checked: !state.owner, hint: String(all.length), onSelect: () => setState({ owner: '' }) },
          { sep: true },
          ...users.map((u) => ({ text: u.email, checked: state.owner === String(u.id), hint: String(counts[u.id] || 0), onSelect: () => setState({ owner: String(u.id) }) })),
          ...(spaces.length ? [{ sep: true }, { label: t('ws.owner.label') }] : []),
          ...spaces.map((w) => ({ text: w.name, icon: 'users', checked: state.owner === `ws:${w.slug}`, hint: String(counts[`ws:${w.slug}`] || 0), onSelect: () => setState({ owner: `ws:${w.slug}` }) })),
        ];
      });
    }
    $$('.seg-btn[data-view]').forEach((b) => b.addEventListener('click', () => setState({ view: b.dataset.view })));
    if (qEl) {
      qEl.addEventListener('input', render);
      qEl.addEventListener('keydown', (e) => { if (e.key === 'Escape' && qEl.value) { e.preventDefault(); qEl.value = ''; render(); } });
    }

    // ----- fragmentos -----
    function statusMain(s) {
      const ex = expiryInfo(s);
      if (ex && ex.expired) return `<span class="status status-danger" title="${esc(t('status.expiredOn', { date: fullDate(s.expires_at) }))}"><span class="dot dot-danger" aria-hidden="true"></span>${esc(t('status.expired'))}</span>`;
      return s.visibility === 'password'
        ? `<span class="status" title="${esc(t('status.needsPassword'))}">${icon('lock')}${esc(t('status.password'))}</span>`
        : `<span class="status"><span class="dot" aria-hidden="true"></span>${esc(t('status.public'))}</span>`;
    }
    function statusSub(s) {
      const out = [];
      const ex = expiryInfo(s);
      if (ex && !ex.expired) out.push(expBadge(s, ex));
      else if (ex) out.push(`<span class="status-sub">${esc(relTime(s.expires_at))}</span>`);
      if (!s.sandbox) out.push(`<span class="nosandbox" title="${esc(t('status.noSandboxTitle'))}">${icon('shieldOff')}${esc(t('status.noSandbox'))}</span>`);
      return out.join('');
    }
    function statusCompact(s) {
      const ex = expiryInfo(s);
      if (ex && ex.expired) return `<span class="status status-danger" title="${esc(t('status.expiredOn', { date: fullDate(s.expires_at) }))}"><span class="dot dot-danger" aria-hidden="true"></span>${esc(t('status.expired'))}</span>`;
      const lock = s.visibility === 'password' ? `<span title="${esc(t('status.needsPassword'))}">${icon('lock')}</span>` : '';
      if (ex) return `<span class="status">${lock}${expBadge(s, ex)}</span>`;
      return s.visibility === 'password'
        ? `<span class="status" title="${esc(t('status.needsPassword'))}">${icon('lock')}${esc(t('status.password'))}</span>`
        : `<span class="status"><span class="dot" aria-hidden="true"></span>${esc(t('status.public'))}</span>`;
    }
    /** Insignia "Expira en 2 h" (ámbar si falta menos de un día). */
    function expBadge(s, ex) {
      const soon = ex.left < 86400;
      return `<span class="exp-badge${soon ? ' is-warn' : ''}" title="${esc(t('status.expiresOn', { date: fullDate(s.expires_at) }))}">${icon('clock')}${esc(t('status.expiresIn', { dur: shortDur(ex.left) }))}</span>`;
    }
    function viewsTitle(s) {
      return s.last_view_at ? t('views.last', { rel: relTime(s.last_view_at), date: fullDate(s.last_view_at) }) : t('views.none');
    }
    const moreBtn = (s) => `<button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="menu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('actionsFor', { name: s.slug }))}" title="${esc(t('actions'))}">${icon('more')}</button>`;

    function sortHeader(key, label, cls = '') {
      const active = state.sort === key;
      const sortAttr = active ? ` aria-sort="${state.dir === 'asc' ? 'ascending' : 'descending'}"` : '';
      const arrow = active ? icon(state.dir === 'asc' ? 'arrowUp' : 'arrowDown') : '';
      return `<th scope="col" class="${cls}"${sortAttr}><button type="button" class="th-sort" data-sort="${key}">${esc(label)}${arrow}</button></th>`;
    }

    /** Columna "Dueño" en /admin: el workspace (si es de uno) o el email del dueño. */
    function ownerCell(s) {
      if (s.workspace) return `<span class="owner-cell owner-ws ellipsis" title="${esc(t('ws.label'))}: ${esc(s.workspace.name)}">${icon('users')}<span class="ellipsis">${esc(s.workspace.name)}</span></span>`;
      return `<span class="ellipsis owner-cell" title="${esc(s.owner_email || '')}">${esc(s.owner_email || '—')}</span>`;
    }

    function rowHtml(s) {
      const url = siteUrl(s.slug);
      const name = s.title || s.slug;
      const views = Number(s.views) || 0;
      return `<tr class="row-click" data-slug="${esc(s.slug)}">
  <td class="col-name"><div class="cell-name"><button type="button" class="name-btn" data-act="detail" title="${esc(name)}">${esc(name)}</button><span class="cell-slug">/s/${esc(s.slug)}/</span>${tagChipsHtml(s.tags)}${noteLineHtml(s)}</div></td>
  <td class="col-status">${statusMain(s)}<span class="col-status-sub">${statusSub(s)}</span></td>
  <td class="num col-views" title="${esc(viewsTitle(s))}">${esc(fmtNum(views))}</td>
  <td class="col-size nowrap cell-meta">${esc(fmtBytes(s.size))}<span class="sep">·</span>${esc(tp('count.files', Number(s.files) || 0))}</td>
  <td class="col-updated nowrap cell-meta" title="${esc(fullDate(s.updated_at))}">${esc(relTime(s.updated_at))}</td>
  ${showOwner ? `<td class="col-owner cell-meta">${ownerCell(s)}</td>` : ''}
  <td class="col-actions"><div class="row-actions">
    <button type="button" class="btn btn-ghost btn-icon btn-sm hover-only" data-act="copy" aria-label="${esc(t('site.copyLinkFor', { slug: s.slug }))}" title="${esc(t('copyLink'))}">${icon('copy')}</button>
    <a class="btn btn-ghost btn-icon btn-sm hover-only" href="${esc(url)}" target="_blank" rel="noopener" aria-label="${esc(t('site.openInTab', { slug: s.slug }))}" title="${esc(t('open'))}">${icon('open')}</a>
    ${moreBtn(s)}
  </div></td>
</tr>`;
    }

    function tableHtml(list) {
      return `<div class="table-wrap"><table class="table sites-table">
<thead><tr>
  ${sortHeader('name', t('col.name'), 'col-name')}
  <th scope="col" class="col-status">${esc(t('col.status'))}</th>
  ${sortHeader('views', t('col.views'), 'num col-views')}
  ${sortHeader('size', t('col.size'), 'col-size')}
  ${sortHeader('recent', t('col.updated'), 'col-updated')}
  ${showOwner ? `<th scope="col" class="col-owner">${esc(t('col.owner'))}</th>` : ''}
  <th scope="col" class="col-actions"><span class="sr-only">${esc(t('actions'))}</span></th>
</tr></thead>
<tbody>${list.map(rowHtml).join('')}</tbody></table></div>`;
    }

    // ----- tarjetas (reconciliadas por slug para no recargar miniaturas) -----
    const cards = new Map(); // slug → { el, thumbSig }
    let grid = null;
    const thumbOk = (s) => s.visibility !== 'password' && !isExpired(s);
    const thumbSig = (s) => `${s.updated_at}|${s.visibility}|${isExpired(s) ? 1 : 0}`;
    const io = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        loadThumb(en.target);
      }
    }, { rootMargin: '200px 0px' }) : null;
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => updateScale()) : null;

    function placeholderHtml(s) {
      const name = s.title || s.slug;
      const initial = esc((name.trim().charAt(0) || '?').toUpperCase());
      if (isExpired(s)) return `<div class="thumb-ph"><span class="thumb-initial">${initial}</span><small>${esc(t('status.expired'))}</small></div>`;
      if (s.visibility === 'password') return `<div class="thumb-ph"><span class="thumb-initial">${initial}</span><small style="display:inline-flex;gap:4px;align-items:center">${icon('lock')}${esc(t('filter.password'))}</small></div>`;
      return `<div class="thumb-ph"><span class="thumb-initial">${initial}</span></div>`;
    }
    function loadThumb(thumb) {
      const s = find(thumb.dataset.slug);
      if (!s || !thumbOk(s) || $('iframe', thumb)) return;
      const f = document.createElement('iframe');
      // Miniatura: sandbox SOLO allow-scripts (NUNCA allow-same-origin: el panel comparte origen con los sitios).
      f.setAttribute('sandbox', 'allow-scripts');
      f.setAttribute('tabindex', '-1');
      f.setAttribute('aria-hidden', 'true');
      f.setAttribute('loading', 'lazy');
      f.setAttribute('scrolling', 'no');
      f.setAttribute('referrerpolicy', 'no-referrer');
      f.title = '';
      f.addEventListener('load', () => thumb.classList.add('is-loaded'), { once: true });
      f.src = `/s/${sitePath(s.slug)}/`;
      thumb.appendChild(f);
    }
    function resetThumb(thumb, s) {
      thumb.classList.remove('is-loaded');
      thumb.innerHTML = placeholderHtml(s);
      if (thumbOk(s)) { if (io) io.observe(thumb); else loadThumb(thumb); }
    }
    function updateScale() {
      if (!grid) return;
      const t = $('.site-card:not([hidden]) .thumb', grid);
      if (t && t.clientWidth) grid.style.setProperty('--thumb-scale', String(t.clientWidth / THUMB_W));
    }
    function cardBodyHtml(s) {
      const name = s.title || s.slug;
      const views = Number(s.views) || 0;
      return `<div class="card-text">
    <button type="button" class="name-btn" data-act="detail" title="${esc(name)}">${esc(name)}</button>
    <span class="cell-slug">/s/${esc(s.slug)}/${showOwner && s.workspace ? ` · ${esc(s.workspace.name)}` : showOwner && s.owner_email ? ` · ${esc(s.owner_email)}` : ''}</span>
    ${tagChipsHtml(s.tags)}${noteLineHtml(s)}
    <div class="card-meta">${statusCompact(s)}<span class="sep">·</span><span title="${esc(viewsTitle(s))}">${esc(tp('count.views', views))}</span><span class="sep">·</span><span title="${esc(fullDate(s.updated_at))}">${esc(relTime(s.updated_at))}</span></div>
  </div>
  ${moreBtn(s)}`;
    }
    function renderCards(sorted, shown) {
      if (!grid || !viewEl.contains(grid)) {
        cards.clear();
        viewEl.innerHTML = '<div class="cards"></div><div class="empty-inline" id="sites-noresults" hidden></div>';
        grid = $('.cards', viewEl);
        if (ro) { ro.disconnect(); ro.observe(grid); }
      }
      const slugs = new Set(sorted.map((s) => s.slug));
      for (const [slug, rec] of cards) if (!slugs.has(slug)) { if (io) io.unobserve($('.thumb', rec.el)); rec.el.remove(); cards.delete(slug); }
      for (const s of sorted) {
        let rec = cards.get(s.slug);
        if (!rec) {
          const el = document.createElement('article');
          el.className = 'site-card';
          el.dataset.slug = s.slug;
          el.innerHTML = `<div class="thumb" data-slug="${esc(s.slug)}" data-act="detail-thumb" aria-hidden="true"></div><div class="card-body"></div>`;
          rec = { el, sig: '' };
          cards.set(s.slug, rec);
        }
        const sig = thumbSig(s);
        if (rec.sig !== sig) { rec.sig = sig; resetThumb($('.thumb', rec.el), s); }
        $('.card-body', rec.el).innerHTML = cardBodyHtml(s);
        rec.el.classList.toggle('is-expired', isExpired(s));
        rec.el.hidden = !shown.has(s.slug);
      }
      // Reordena solo si cambió el orden (mover un iframe lo recarga)
      const desired = sorted.map((s) => cards.get(s.slug).el);
      const current = Array.from(grid.children);
      if (desired.length !== current.length || desired.some((el, i) => el !== current[i])) desired.forEach((el) => grid.appendChild(el));
      requestAnimationFrame(updateScale);
      return grid;
    }

    function emptyHtml() {
      if (mode === 'dashboard' && space && !spaceKnown) {
        return `<div class="empty"><span class="empty-icon">${icon('users', 20)}</span><p>${esc(t('ws.notFound'))}</p><a class="btn" href="/">${icon('user')}<span>${esc(t('ws.goPersonal'))}</span></a></div>`;
      }
      if (mode === 'dashboard' && space) {
        return `<div class="empty"><span class="empty-icon">${icon('users', 20)}</span><p>${esc(t(onNew ? 'ws.empty' : 'ws.emptyViewer'))}</p>${onNew ? `<button type="button" class="btn btn-primary" data-act="new">${icon('plus')}<span>${esc(t('empty.newSite'))}</span></button>` : ''}${trashLinkHtml()}</div>`;
      }
      if (mode === 'dashboard') {
        return `<div class="empty"><span class="empty-icon">${icon('globe', 20)}</span><p>${esc(t('empty.dashboard'))}</p>${onNew ? `<button type="button" class="btn btn-primary" data-act="new">${icon('plus')}<span>${esc(t('empty.newSite'))}</span></button>` : ''}<p class="hint">${esc(t('empty.hint')).replace('{link}', `<a href="/settings/connect">${esc(t('empty.connect'))}</a>`)}</p>${trashLinkHtml()}</div>`;
      }
      return `<div class="empty"><span class="empty-icon">${icon('globe', 20)}</span><p>${esc(t('empty.admin'))}</p>${trashLinkHtml()}</div>`;
    }
    const noResultsHtml = () => `${esc(t('noResults'))} <button type="button" class="btn btn-sm" data-act="clear" style="margin-left:6px">${esc(t('clearFilters'))}</button>`;

    function render() {
      const q = (qEl && qEl.value.trim().toLowerCase()) || '';
      const vis = visible();
      if (countEl) countEl.textContent = vis.length ? String(vis.length) : '';
      sidebarCounts(vis);
      const ownerOk = (s) => !state.owner || (state.owner.startsWith('ws:')
        ? !!s.workspace && `ws:${s.workspace.slug}` === state.owner
        : !s.workspace && String(s.owner_id) === state.owner);
      const match = (s) => FILTER_FN[state.filter](s) && ownerOk(s) && tagOk(s)
        && (!q || [s.slug, s.title, s.owner_email, s.workspace && s.workspace.name].some((v) => String(v || '').toLowerCase().includes(q)));
      const sign = state.dir === 'asc' ? 1 : -1;
      const sorted = vis.slice().sort((a, b) => sign * SORT_FN[state.sort](a, b) || a.slug.localeCompare(b.slug));
      const list = sorted.filter(match);
      const toolbar = viewEl.previousElementSibling;
      const inTrash = state.filter === 'trash';
      if (toolbar && toolbar.classList.contains('toolbar')) {
        toolbar.hidden = !vis.length && !inTrash;
        sortBtn.hidden = inTrash;
        $$('.segmented', toolbar).forEach((x) => { x.hidden = inTrash; });
      }
      if (inTrash) { grid = null; cards.clear(); viewEl.innerHTML = trashHtml(q); return; }
      if (!vis.length) { grid = null; cards.clear(); viewEl.innerHTML = emptyHtml(); return; }
      if (state.view === 'cards') {
        renderCards(sorted, new Set(list.map((s) => s.slug)));
        const nr = $('#sites-noresults', viewEl);
        nr.hidden = !!list.length;
        if (!list.length) nr.innerHTML = noResultsHtml();
      } else {
        grid = null; cards.clear();
        viewEl.innerHTML = list.length ? tableHtml(list) : `<div class="empty-inline">${noResultsHtml()}</div>`;
      }
    }

    // ----- papelera -----
    let trash = null;      // null = sin cargar
    let trashDays = null;  // TRASH_DAYS del servidor
    const trashVisible = () => (canTrash ? (trash || []) : []).filter((x) => mode !== 'dashboard'
      || (space ? x.workspace === space : !x.workspace && x.owner_id === user.id));
    const findTrash = (id) => (trash || []).find((x) => String(x.id) === String(id));
    async function loadTrash() {
      if (!canTrash) return;
      try {
        const r = await api('GET', '/api/trash');
        trash = Array.isArray(r.trash) ? r.trash : [];
        trashDays = Number(r.days) || 0;
        if (state.filter === 'trash' || !visible().length) render(); else sidebarCounts();
      } catch (e) { if (state.filter === 'trash') toast(e.message, 'error'); }
    }
    /** Vistas de la barra lateral: cuál está activa y cuántos sitios hay en cada una (solo dashboard). */
    function sidebarCounts(vis = visible()) {
      if (mode !== 'dashboard') return;
      syncSidebarViews(state.filter, { soon: vis.filter(isSoon).length, password: vis.filter(FILTER_FN.password).length, trash: trash ? trashVisible().length : 0 });
    }
    function trashLinkHtml() {
      const n = trashVisible().length;
      return n ? `<p><button type="button" class="btn btn-ghost" data-act="view-trash">${icon('trash')}<span>${esc(t('trash.view', { count: fmtNum(n) }))}</span></button></p>` : '';
    }
    function purgeText(x) {
      const d = parseDate(x.purge_at);
      const left = d ? (d.getTime() - Date.now()) / 1000 : 0;
      return left > 60 ? t('trash.purgeIn', { dur: shortDur(left) }) : t('trash.purgeSoon');
    }
    function trashRowHtml(x) {
      const name = x.title || x.slug;
      const reason = t(`trash.reason.${x.deleted_reason}`) || x.deleted_reason;
      return `<tr data-trash-id="${esc(x.id)}">
  <td class="col-name"><div class="cell-name"><span class="trash-name" title="${esc(name)}">${esc(name)}</span><span class="cell-slug">/s/${esc(x.slug)}/</span></div></td>
  <td class="col-status"><span class="status">${esc(reason)}</span><span class="status-sub" title="${esc(fullDate(x.purge_at))}">${esc(t('trash.purgeLine', { when: purgeText(x) }))}</span></td>
  <td class="col-updated nowrap cell-meta" title="${esc(fullDate(x.deleted_at))}">${esc(relTime(x.deleted_at))}</td>
  <td class="col-size nowrap cell-meta">${esc(fmtBytes(x.size))}<span class="sep">·</span>${esc(tp('count.files', Number(x.files) || 0))}</td>
  ${showOwner ? `<td class="col-owner cell-meta"><span class="ellipsis owner-cell" title="${esc(x.owner_email || '')}">${esc(x.owner_email || '—')}</span></td>` : ''}
  <td class="col-actions"><div class="row-actions">
    <button type="button" class="btn btn-sm trash-restore" data-act="restore" aria-label="${esc(t('trash.restoreAria', { name }))}">${icon('undo')}<span>${esc(t('trash.restore'))}</span></button>
    <button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="trash-menu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('actionsFor', { name: x.slug }))}" title="${esc(t('actions'))}">${icon('more')}</button>
  </div></td>
</tr>`;
    }
    function trashHtml(q) {
      const note = trashDays ? `<p class="trash-note">${icon('trash')}<span>${esc(tp('trash.note', trashDays))}</span></p>` : '';
      if (!trash) return `${note}<div class="empty-inline">${esc(t('loading'))}</div>`;
      const all = trashVisible();
      const list = all.filter((x) => !q || [x.slug, x.title, x.owner_email].some((v) => String(v || '').toLowerCase().includes(q)));
      if (!all.length) return `${note}<div class="empty"><span class="empty-icon">${icon('trash', 20)}</span><p>${esc(t('trash.empty'))}</p></div>`;
      if (!list.length) return `${note}<div class="empty-inline">${noResultsHtml()}</div>`;
      return `${note}<div class="table-wrap"><table class="table sites-table trash-table">
<thead><tr>
  <th scope="col" class="col-name">${esc(t('col.name'))}</th>
  <th scope="col" class="col-status">${esc(t('col.status'))}</th>
  <th scope="col" class="col-updated">${esc(t('trash.col.deleted'))}</th>
  <th scope="col" class="col-size">${esc(t('col.size'))}</th>
  ${showOwner ? `<th scope="col" class="col-owner">${esc(t('col.owner'))}</th>` : ''}
  <th scope="col" class="col-actions"><span class="sr-only">${esc(t('actions'))}</span></th>
</tr></thead>
<tbody>${list.map(trashRowHtml).join('')}</tbody></table></div>`;
    }
    async function restoreTrashed(x, slug) {
      try {
        const r = await api('POST', `/api/trash/${encodeURIComponent(x.id)}/restore`, slug ? { slug } : {});
        toast(t('toast.siteRestored'));
        await Promise.all([reload(), loadTrash()]);
        render();
        refreshUsage();
        return r;
      } catch (err) {
        if (err.code === 'err.slugTaken') {
          const ns = await promptDialog({ title: t('trash.slugTakenTitle', { slug: x.slug }), desc: t('trash.slugTakenDesc'), label: t('trash.newSlug'), value: `${siteName(x)}-2`.slice(0, 63), ok: t('trash.restore') });
          if (ns && ns.trim()) return restoreTrashed(x, ns.trim().toLowerCase());
        } else toast(err.message, 'error');
      }
      return null;
    }
    async function purgeTrashed(x) {
      const ok = await confirmDialog({ title: t('trash.purgeTitle', { name: x.title || x.slug }), desc: t('trash.purgeDesc'), confirm: t('trash.purgeConfirm'), danger: true });
      if (!ok) return;
      try {
        await api('DELETE', `/api/trash/${encodeURIComponent(x.id)}`);
        toast(t('toast.sitePurged'));
        trash = (trash || []).filter((y) => y.id !== x.id);
        render();
        loadTrash();
      } catch (err) { toast(err.message, 'error'); }
    }
    const trashItems = (x) => [
      { text: t('trash.restore'), icon: 'undo', onSelect: () => restoreTrashed(x) },
      { sep: true },
      { text: t('trash.purge'), icon: 'trash', danger: true, onSelect: () => purgeTrashed(x) },
    ];

    // ----- expiración: extender -----
    function extendItems(s) {
      return [
        { label: t('extend.label') },
        ...['1d', '7d', '30d', 'never'].map((k) => ({ text: t(`extend.${k}`), onSelect: () => setExpiry(s, k) })),
        { sep: true },
        { text: t('extend.custom'), icon: 'clock', onSelect: async () => { const iso = await pickExpiryDate(s); if (iso) setExpiry(s, iso); } },
      ];
    }
    async function setExpiry(s, expires) {
      try {
        const r = await api('PATCH', `/api/sites/${encodeURIComponent(s.slug)}`, { expires });
        toast(r.site && r.site.expires_at ? t('toast.expiryUpdated', { when: fullDate(r.site.expires_at) }) : t('toast.expiryNever'));
        if (r.site && detail.site && detail.site.slug === s.slug) { detail.site = r.site; fillDetailHead(r.site); fillSettings(r.site); }
        reload();
      } catch (err) { toast(err.message, 'error'); }
    }

    async function reload() {
      try {
        const r = await api('GET', '/api/sites');
        all = Array.isArray(r.sites) ? r.sites : [];
        render();
        if (detail.site) { const s = find(detail.site.slug); if (s) { detail.site = s; fillDetailHead(s); } }
      } catch (e) { toast(e.message, 'error'); }
    }

    // Refresca tiempos relativos sin interrumpir la interacción
    setInterval(() => {
      if (document.hidden || activeMenu || viewEl.contains(document.activeElement) || anyModalOpen()) return;
      render();
    }, 60000);

    // ----- acciones -----
    function siteMenuItems(s, inDetail, trigger) {
      const url = siteUrl(s.slug);
      return [
        inDetail ? null : { text: t('open'), icon: 'open', href: url },
        { text: t('copyLink'), icon: 'copy', onSelect: () => copyText(url) },
        inDetail ? null : { text: t('menu.preview'), icon: 'preview', onSelect: () => openDetail(s, 'preview') },
        { text: t('menu.qr'), icon: 'qr', onSelect: () => openQr(url, fileSafe(s.slug)) },
        { text: t('menu.download'), icon: 'download', onSelect: () => downloadZip(s.slug) },
        { sep: true },
        publisher && canEdit(s) ? { text: t('menu.replace'), icon: 'upload', onSelect: () => publisher.openReplace(s) } : null,
        { text: t('menu.versions'), icon: 'history', hint: s.versions ? String(s.versions) : '', onSelect: () => openDetail(s, 'versions') },
        { text: t('stats.menu'), icon: 'chart', onSelect: () => openDetail(s, 'stats') },
        canEdit(s) ? { text: t('menu.extend'), icon: 'clock', onSelect: () => { if (trigger && trigger.isConnected) openMenu(trigger, extendItems(s), { align: 'end' }); } } : null,
        canEdit(s) ? { text: t('menu.settings'), icon: 'settings', onSelect: () => openDetail(s, 'settings') } : null,
        canDelete(s) ? { sep: true } : null,
        canDelete(s) ? { text: t('menu.delete'), icon: 'trash', danger: true, onSelect: () => removeSite(s) } : null,
      ];
    }

    async function removeSite(s) {
      // Con papelera se puede deshacer: basta una confirmación normal (sin escribir el slug)
      const toTrash = trashDays > 0;
      const ok = await confirmDialog({
        title: t('delete.title', { name: s.title || s.slug }),
        desc: toTrash ? tp('trash.deleteDesc', trashDays, { slug: s.slug }) : t('delete.desc', { slug: s.slug }),
        confirm: toTrash ? t('trash.deleteConfirm') : t('delete.confirm'),
        danger: true,
        typeText: toTrash ? '' : s.slug,
      });
      if (!ok) return;
      try {
        const r = await api('DELETE', `/api/sites/${encodeURIComponent(s.slug)}`);
        const days = Number(r && r.trash_days) || 0;
        toast(days > 0 ? tp('toast.siteTrashed', days) : t('toast.siteDeleted'));
        if (detail.site && detail.site.slug === s.slug && detailEl.open) detailEl.close();
        all = all.filter((x) => x.slug !== s.slug);
        render();
        reload();
        loadTrash();
        refreshUsage();
      } catch (err) { toast(err.message, 'error'); }
    }

    viewEl.addEventListener('click', (e) => {
      const sortB = e.target.closest('[data-sort]');
      if (sortB) {
        const k = sortB.dataset.sort;
        setState(state.sort === k ? { dir: state.dir === 'asc' ? 'desc' : 'asc' } : { sort: k, dir: defaultDir(k) });
        const again = $(`[data-sort="${k}"]`, viewEl);
        if (again) again.focus();
        return;
      }
      const btn = e.target.closest('[data-act]');
      if (btn && btn.dataset.act === 'new') { if (onNew) onNew(); return; }
      if (btn && btn.dataset.act === 'clear') { if (qEl) qEl.value = ''; setState({ filter: state.filter === 'trash' ? 'trash' : 'all', owner: '', tags: [] }); return; }
      if (btn && btn.dataset.act === 'view-trash') { setState({ filter: 'trash' }); return; }
      const trow = e.target.closest('[data-trash-id]');
      if (trow) {
        const x = findTrash(trow.dataset.trashId);
        if (!x || !btn) return;
        if (btn.dataset.act === 'restore') { btn.disabled = true; restoreTrashed(x).finally(() => { if (btn.isConnected) btn.disabled = false; }); }
        else if (btn.dataset.act === 'trash-menu') toggleMenu(btn, () => trashItems(x), { align: 'end' });
        return;
      }
      const holder = e.target.closest('[data-slug]');
      const s = holder && find(holder.dataset.slug);
      if (!s) return;
      if (btn) {
        const act = btn.dataset.act;
        if (act === 'copy') copyText(siteUrl(s.slug));
        else if (act === 'detail' || act === 'detail-thumb') openDetail(s, 'preview');
        else if (act === 'menu') toggleMenu(btn, () => siteMenuItems(s, false, btn), { align: 'end' });
        return;
      }
      // Clic en la fila (no en enlaces ni botones) abre el detalle
      if (e.target.closest('a, button, input, select, label')) return;
      if (holder.tagName === 'TR' && !(window.getSelection() && String(window.getSelection()).length)) openDetail(s, 'preview');
    });
    viewEl.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const tbtn = e.target.closest('[data-act=trash-menu]');
      const x = tbtn && findTrash(tbtn.closest('[data-trash-id]').dataset.trashId);
      if (x) { e.preventDefault(); openMenu(tbtn, trashItems(x), { align: 'end', focusLast: e.key === 'ArrowUp' }); return; }
      const btn = e.target.closest('[data-act=menu]');
      if (!btn) return;
      const holder = btn.closest('[data-slug]');
      const s = holder && find(holder.dataset.slug);
      if (!s) return;
      e.preventDefault();
      openMenu(btn, siteMenuItems(s, false, btn), { align: 'end', focusLast: e.key === 'ArrowUp' });
    });

    // ----- panel de detalle -----
    const detailEl = document.getElementById('detail');
    const detail = { site: null, filesFor: '', framePath: '' };
    let detailTabs = null;
    const frame = detailEl && $('#detail-frame', detailEl);
    const stageEl = detailEl && $('#detail-stage', detailEl);
    const viewportEl = detailEl && $('#detail-viewport', detailEl);
    const DEFAULT_PREVIEW_W = 1440;

    /** Dibuja el sitio al ancho real elegido (el sitio ve ese innerWidth) y lo escala si no cabe en el panel. */
    function fitPreview() {
      if (!stageEl || !stageEl.clientWidth) return;
      const w = Number(stageEl.dataset.width) || DEFAULT_PREVIEW_W;
      const h = stageEl.clientHeight;
      const scale = Math.min(1, stageEl.clientWidth / w);
      viewportEl.style.width = `${Math.floor(w * scale)}px`;
      viewportEl.classList.toggle('framed', w * scale < stageEl.clientWidth - 1);
      frame.style.width = `${w}px`;
      frame.style.height = `${Math.ceil(h / scale)}px`;
      frame.style.transform = scale < 1 ? `scale(${scale})` : '';
      $('#detail-scale', detailEl).textContent = scale < 1 ? `${Math.round(scale * 100)}%` : '';
    }
    function setPreviewWidth(w) {
      stageEl.dataset.width = String(w);
      $$('[data-width]', detailEl).forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.width === String(w))));
      fitPreview();
    }

    function fillDetailHead(s) {
      const url = siteUrl(s.slug);
      $('#detail-title', detailEl).textContent = s.title || s.slug;
      setHeadUrl(url);
    }
    /** La cabecera muestra (y «Abrir» abre) el archivo que se está previsualizando. */
    function setHeadUrl(url) {
      const link = $('#detail-url', detailEl);
      link.href = url; link.textContent = url.replace(/^https?:\/\//, '');
      $('#detail-open', detailEl).href = url;
    }
    function setFrame(path) {
      if (!detail.site) return;
      detail.framePath = path;
      // El iframe tiene sandbox SIN allow-same-origin (ver CONTRACT); no se toca aquí.
      frame.src = `/s/${sitePath(detail.site.slug)}/${encPath(path)}`;
      setHeadUrl(siteUrl(detail.site.slug) + encPath(path));
    }
    function onDetailTab(id) {
      $('#detail-tools', detailEl).hidden = id !== 'preview';
      const s = detail.site;
      if (!s) return;
      if (id === 'preview' && frame.getAttribute('src') === 'about:blank') setFrame('');
      else if (id === 'files' && detail.filesFor !== s.slug) loadFiles();
      else if (id === 'versions') loadVersions();
      else if (id === 'stats') renderSiteStats($('#detail-stats', detailEl), s.slug);
    }
    function openDetail(s, tab = 'preview') {
      if (!detailEl) return;
      const changed = !detail.site || detail.site.slug !== s.slug;
      detail.site = s;
      if (changed) { detail.filesFor = ''; frame.src = 'about:blank'; }
      // En pantallas angostas una vista de escritorio queda diminuta: se abre en móvil
      if (!detailEl.open) setPreviewWidth(matchMedia('(max-width: 45em)').matches ? 390 : DEFAULT_PREVIEW_W);
      fillDetailHead(s);
      fillSettings(s);
      applyDetailAccess(s);
      if (!detailEl.open) detailEl.showModal();
      detailTabs.select(tab === 'settings' && !canEdit(s) ? 'preview' : tab, true);
    }
    /** Lector: sin pestaña de ajustes ni zona de peligro; editor: ajustes sin borrar. */
    function applyDetailAccess(s) {
      const settingsTab = $('#dtab-settings', detailEl);
      if (settingsTab) settingsTab.hidden = !canEdit(s);
      const danger = $('#detail-danger', detailEl);
      if (danger) danger.hidden = !canDelete(s);
      if (!canEdit(s) && detailTabs && detailTabs.current === 'settings') detailTabs.select('preview');
    }

    async function loadFiles() {
      const s = detail.site;
      const ul = $('#detail-files', detailEl);
      const count = $('#detail-files-count', detailEl);
      ul.innerHTML = `<li class="file-size">${esc(t('loading'))}</li>`;
      count.textContent = '';
      try {
        const r = await api('GET', `/api/sites/${encodeURIComponent(s.slug)}/files`);
        if (!detail.site || detail.site.slug !== s.slug) return;
        const files = (Array.isArray(r.files) ? r.files : []).slice().sort((a, b) => String(a.path).localeCompare(String(b.path)));
        detail.filesFor = s.slug;
        const total = files.reduce((a, f) => a + (Number(f.size) || 0), 0);
        count.textContent = t('files.summary', { files: tp('count.files', files.length), size: fmtBytes(total) });
        ul.innerHTML = files.length ? files.map((f) => `<li>${icon('file')}<button type="button" class="file-btn" data-path="${esc(f.path)}" title="${esc(t('files.viewInPreview'))}">${esc(f.path)}</button><span class="file-size">${esc(fmtBytes(f.size))}</span><a class="btn btn-ghost btn-icon btn-sm" href="/s/${esc(sitePath(s.slug))}/${esc(encPath(f.path))}" target="_blank" rel="noopener" aria-label="${esc(t('files.openInTab', { path: f.path }))}" title="${esc(t('openInTab'))}">${icon('open')}</a></li>`).join('') : `<li class="file-size">${esc(t('files.none'))}</li>`;
      } catch (e) { ul.innerHTML = `<li class="form-error">${esc(e.message)}</li>`; }
    }

    async function loadVersions() {
      const s = detail.site;
      const box = $('#detail-versions', detailEl);
      box.innerHTML = `<p class="file-size">${esc(t('loading'))}</p>`;
      try {
        const r = await api('GET', `/api/sites/${encodeURIComponent(s.slug)}/versions`);
        if (!detail.site || detail.site.slug !== s.slug) return;
        const vs = Array.isArray(r.versions) ? r.versions : [];
        const cur = find(s.slug) || s;
        const dlBtn = (n, label) => `<button type="button" class="btn btn-ghost btn-icon btn-sm" data-dl="${esc(n)}" aria-label="${esc(label)}" title="${esc(label)}">${icon('download')}</button>`;
        const current = `<li class="version"><div class="version-main"><div class="version-title">${esc(t('versions.current'))} <span class="version-tag">${esc(t('versions.live'))}</span></div><div class="version-sub" title="${esc(fullDate(cur.updated_at))}">${esc(relTime(cur.updated_at))} · ${esc(fmtBytes(cur.size))} · ${esc(tp('count.files', Number(cur.files) || 0))}</div></div>${dlBtn('', t('menu.download'))}</li>`;
        box.innerHTML = `<ul class="version-list">${current}${vs.map((v) => `<li class="version"><div class="version-main"><div class="version-title mono">v${esc(v.n)}</div><div class="version-sub">${esc(fullDate(v.created_at))} · ${esc(fmtBytes(v.size))} · ${esc(tp('count.files', Number(v.files) || 0))}</div></div><div class="version-actions">${dlBtn(v.n, t('versions.download', { n: v.n }))}${canEdit(cur) ? `<button type="button" class="btn btn-sm" data-n="${esc(v.n)}">${icon('history')}<span>${esc(t('versions.restore'))}</span></button>` : ''}</div></li>`).join('')}</ul>${vs.length ? '' : `<p class="empty-inline">${esc(t('versions.none'))}</p>`}`;
      } catch (e) {
        box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
      }
    }

    // Ajustes
    const sForm = detailEl && $('#settings-form', detailEl);
    function syncPwField() {
      const isPw = sForm.visibility.value === 'password';
      $('#settings-password-field', detailEl).hidden = !isPw;
      const already = detail.site && detail.site.visibility === 'password';
      sForm.password.required = isPw && !already;
      $('#settings-password-hint', detailEl).textContent = already ? t('settings.pwKeep') : t('settings.pwNew');
    }
    function renderRedirects(s) {
      const box = $('#settings-redirects', detailEl);
      const list = Array.isArray(s.redirects) ? s.redirects : [];
      box.hidden = !list.length;
      box.innerHTML = list.length ? `<p class="label">${esc(t('sites.redirects.label'))}</p><ul class="redirect-list">${list.map((o) =>
        `<li><span class="mono">/s/${esc(o)}/</span><button type="button" class="btn btn-sm btn-ghost" data-release="${esc(o)}">${esc(t('sites.redirects.release'))}</button></li>`).join('')}</ul>` : '';
    }
    // ----- nota y etiquetas (Configuración) -----
    const tagEdit = { names: [], saved: [], suggest: new Map() }; // suggest: clave → {name, color} del espacio
    const tagListEl = detailEl ? $('#settings-tags-list', detailEl) : null;
    const tagInput = detailEl ? $('#settings-tags-input', detailEl) : null;
    const savedTag = (name) => tagEdit.saved.find((x) => tagKey(x.name) === tagKey(name));
    function renderTagEditor() {
      if (!tagListEl) return;
      tagListEl.innerHTML = tagEdit.names.map((n) => {
        const saved = savedTag(n);
        const color = (saved || tagEdit.suggest.get(tagKey(n)) || {}).color || 'gray';
        return `<span class="tag tag-${esc(color)}${saved ? '' : ' is-new'}"><button type="button" class="tag-name" data-tag-color="${esc(n)}"${saved ? ` aria-haspopup="menu" title="${esc(t('tags.colorTitle'))}"` : ` disabled title="${esc(t('tags.colorAfterSave'))}"`}>${esc(n)}</button><button type="button" class="tag-x" data-tag-remove="${esc(n)}" aria-label="${esc(t('tags.remove', { tag: n }))}" title="${esc(t('tags.remove', { tag: n }))}">×</button></span>`;
      }).join('');
      const dl = $('#settings-tags-dl', detailEl);
      const used = new Set(tagEdit.names.map(tagKey));
      dl.innerHTML = [...tagEdit.suggest.values()].filter((x) => !used.has(tagKey(x.name))).map((x) => `<option value="${esc(x.name)}"></option>`).join('');
      tagInput.placeholder = tagEdit.names.length >= 10 ? t('tags.max', { max: 10 }) : t('tags.add');
    }
    /** Agrega lo escrito en el campo. false si no es válido (y avisa). */
    function addTypedTags() {
      const raw = tagInput.value;
      if (!raw.trim()) return true;
      for (const part of raw.split(',')) {
        const n = part.replace(/\s+/g, ' ').trim().replace(/^#+/, '').trim();
        if (!n) continue;
        if ([...n].length > 32) { toast(t('tags.tooLong', { max: 32 }), 'error'); return false; }
        if (tagEdit.names.some((x) => tagKey(x) === tagKey(n))) continue;
        if (tagEdit.names.length >= 10) { toast(t('tags.max', { max: 10 }), 'error'); return false; }
        const known = tagEdit.suggest.get(tagKey(n));
        tagEdit.names.push(known ? known.name : n);
      }
      tagInput.value = '';
      renderTagEditor();
      return true;
    }
    async function loadTagSuggest(s) {
      try {
        const r = await api('GET', `/api/tags?site=${encodeURIComponent(s.slug)}`);
        if (!detail.site || detail.site.slug !== s.slug) return;
        tagEdit.suggest = new Map((r.tags || []).map((x) => [tagKey(x.name), x]));
        renderTagEditor();
      } catch { /* sin sugerencias */ }
    }
    function noteHint(s) {
      return s.note && s.note_by
        ? t('tags.noteBy', { name: s.note_by.name || s.note_by.email, rel: relTime(s.note_at) })
        : t('tags.noteHint');
    }

    function fillSettings(s) {
      sForm.reset();
      sForm.title.value = s.title || '';
      sForm.note.value = s.note || '';
      $('#settings-note-hint', detailEl).textContent = noteHint(s);
      tagEdit.saved = (s.tags || []).slice();
      tagEdit.names = tagEdit.saved.map((x) => x.name);
      tagEdit.suggest = new Map(tagEdit.saved.map((x) => [tagKey(x.name), x]));
      if (tagInput) tagInput.value = '';
      renderTagEditor();
      if (canEdit(s)) loadTagSuggest(s);
      // El campo edita el nombre; el prefijo muestra el workspace (/s/equipo/)
      sForm.slug.value = siteName(s);
      $('#settings-slug-prefix', detailEl).textContent = s.workspace ? `/s/${s.workspace.slug}/` : '/s/';
      renderRedirects(s);
      // Mover de espacio: dueño del sitio personal, dueño del workspace o admin; destinos donde puedo publicar
      const spaceField = $('#settings-space-field', detailEl);
      const targets = wsList().filter((w) => isAdmin || ROLE_RANK[w.role] >= 2);
      spaceField.hidden = !canDelete(s) || !targets.length;
      sForm.workspace.innerHTML = `<option value="">${esc(t('ws.personal'))}</option>${targets.map((w) => `<option value="${esc(w.slug)}">${esc(w.name)}</option>`).join('')}`;
      sForm.workspace.value = s.workspace ? s.workspace.slug : '';
      if (sForm.workspace.value !== (s.workspace ? s.workspace.slug : '')) spaceField.hidden = true; // su workspace no está en la lista
      const ownerField = $('#settings-owner-field', detailEl);
      if (ownerField) {
        // Transferir: solo en /admin (ahí el panel conoce la lista de usuarios) y solo sitios personales
        const opts = users.filter((u) => !u.disabled || u.id === s.owner_id);
        ownerField.hidden = opts.length < 2 || !!s.workspace;
        sForm.owner_id.innerHTML = opts.map((u) => `<option value="${esc(String(u.id))}">${esc(u.email)}</option>`).join('');
        sForm.owner_id.value = String(s.owner_id);
      }
      sForm.visibility.value = s.visibility === 'password' ? 'password' : 'public';
      if (sForm.sandbox) {
        // Solo los sitios de un admin pueden ir sin sandbox (comparten origen con el panel)
        sForm.sandbox.checked = !!s.sandbox;
        sForm.sandbox.disabled = s.owner_role !== 'admin';
        $('#settings-sandbox-hint', detailEl).textContent = sForm.sandbox.disabled ? t('settings.sandboxLocked') : t('settings.sandboxHint');
      }
      if (sForm.expires) sForm.expires.value = '';
      const ex = expiryInfo(s);
      $('#settings-expiry-hint', detailEl).textContent = !ex ? t('settings.expiryNone')
        : ex.expired ? t('settings.expiryExpired', { date: fullDate(s.expires_at) })
          : t('settings.expiryActive', { date: fullDate(s.expires_at), dur: shortDur(ex.left) });
      syncPwField();
    }

    if (detailEl) {
      detailTabs = wireTabs($('#detail-tabs', detailEl), onDetailTab);
      detailEl.addEventListener('close', () => { frame.src = 'about:blank'; detail.site = null; detail.filesFor = ''; });
      $('#detail-copy', detailEl).addEventListener('click', () => detail.site && copyText(siteUrl(detail.site.slug)));
      bindMenu($('#detail-more', detailEl), () => (detail.site ? siteMenuItems(detail.site, true, $('#detail-more', detailEl)) : []), { align: 'end' });
      bindMenu($('#settings-extend', detailEl), () => (detail.site ? extendItems(detail.site) : []));
      $('#detail-reload', detailEl).addEventListener('click', () => setFrame(detail.framePath || ''));
      $$('[data-width]', detailEl).forEach((b) => b.addEventListener('click', () => setPreviewWidth(b.dataset.width)));
      if ('ResizeObserver' in window) new ResizeObserver(fitPreview).observe(stageEl);
      $('#detail-files', detailEl).addEventListener('click', (e) => {
        const b = e.target.closest('button[data-path]');
        if (!b) return;
        setFrame(b.dataset.path);
        detailTabs.select('preview', true);
      });
      $('#detail-versions', detailEl).addEventListener('click', async (e) => {
        const dl = e.target.closest('button[data-dl]');
        if (dl && detail.site) { downloadZip(detail.site.slug, dl.dataset.dl); return; }
        const b = e.target.closest('button[data-n]');
        const s = detail.site;
        if (!b || !s) return;
        const n = b.dataset.n;
        const ok = await confirmDialog({
          title: t('restore.title', { n }),
          desc: t('restore.desc', { n, slug: s.slug }),
          confirm: t('restore.confirm'),
        });
        if (!ok) return;
        b.disabled = true;
        try {
          await api('POST', `/api/sites/${encodeURIComponent(s.slug)}/rollback/${encodeURIComponent(n)}`);
          toast(t('toast.restored', { n }));
          detail.filesFor = '';
          frame.src = 'about:blank';
          await reload();
          loadVersions();
        } catch (err) { toast(err.message, 'error'); b.disabled = false; }
      });
      $$('input[name=visibility]', sForm).forEach((r) => r.addEventListener('change', syncPwField));
      sForm.workspace.addEventListener('change', () => {
        const ws = sForm.workspace.value;
        $('#settings-slug-prefix', detailEl).textContent = ws ? `/s/${ws}/` : '/s/';
        const ownerField = $('#settings-owner-field', detailEl);
        if (ownerField && detail.site) ownerField.hidden = !!ws || !!detail.site.workspace || sForm.owner_id.options.length < 2;
      });
      $('#settings-redirects', detailEl).addEventListener('click', async (e) => {
        const b = e.target.closest('button[data-release]');
        const s = detail.site;
        if (!b || !s) return;
        const old = b.dataset.release;
        const ok = await confirmDialog({ title: t('sites.redirects.releaseTitle', { slug: old }), desc: t('sites.redirects.releaseDesc'), confirm: t('sites.redirects.release'), danger: true });
        if (!ok) return;
        try {
          const r = await api('DELETE', `/api/sites/${encodeURIComponent(s.slug)}/redirects/${encodeURIComponent(old)}`);
          toast(t('sites.toast.released'));
          if (r && r.site) { detail.site = r.site; renderRedirects(r.site); }
          reload();
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#settings-tags', detailEl).addEventListener('click', (e) => {
        if (e.target === e.currentTarget || e.target === tagListEl) tagInput.focus();
        const rm = e.target.closest('[data-tag-remove]');
        if (rm) {
          tagEdit.names = tagEdit.names.filter((x) => x !== rm.dataset.tagRemove);
          renderTagEditor();
          tagInput.focus();
          return;
        }
        const cb = e.target.closest('[data-tag-color]');
        const s = detail.site;
        if (!cb || cb.disabled || !s) return;
        const saved = savedTag(cb.dataset.tagColor);
        if (!saved) return;
        openMenu(cb, [
          { label: t('tags.colorFor', { tag: saved.name }) },
          ...TAG_COLORS.map((c) => ({
            text: t(`tags.color.${c}`), swatch: c, checked: saved.color === c,
            onSelect: async () => {
              try {
                const r = await api('PATCH', '/api/tags', { site: s.slug, name: saved.name, color: c });
                const color = (r && r.tag && r.tag.color) || c;
                saved.color = color;
                const sug = tagEdit.suggest.get(tagKey(saved.name));
                if (sug) sug.color = color;
                renderTagEditor();
                reload();
              } catch (err) { toast(err.message, 'error'); }
            },
          })),
        ]);
      });
      tagInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault(); // Enter no envía el formulario: agrega la etiqueta
          addTypedTags();
        } else if (e.key === 'Backspace' && !tagInput.value && tagEdit.names.length) {
          tagEdit.names.pop();
          renderTagEditor();
        }
      });
      // Elegir una sugerencia del datalist la agrega directamente
      tagInput.addEventListener('input', (e) => {
        if (e.inputType && e.inputType !== 'insertReplacementText') return;
        if (tagEdit.suggest.has(tagKey(tagInput.value.trim()))) addTypedTags();
      });
      sForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const s = detail.site;
        if (!s) return;
        if (!sForm.reportValidity()) return;
        if (!addTypedTags()) return; // lo escrito sin Enter también cuenta
        const body = { title: sForm.title.value.trim(), visibility: sForm.visibility.value, note: sForm.note.value, tags: tagEdit.names.slice() };
        if (body.visibility === 'password' && sForm.password.value) body.password = sForm.password.value;
        if (sForm.sandbox && !sForm.sandbox.disabled) body.sandbox = sForm.sandbox.checked;
        if (sForm.expires && sForm.expires.value) body.expires = sForm.expires.value;
        const newName = sForm.slug.value.trim();
        if (newName !== siteName(s)) body.slug = newName;
        const curWs = s.workspace ? s.workspace.slug : '';
        const toWs = $('#settings-space-field', detailEl).hidden ? curWs : sForm.workspace.value;
        if (toWs !== curWs) {
          const w = wsList().find((x) => x.slug === toWs);
          const spaceName = w ? w.name : t('ws.personal');
          const ok = await confirmDialog({
            title: t('ws.move.title', { name: s.title || s.slug, space: spaceName }),
            desc: t('ws.move.desc', { url: `${base}/s/${toWs ? `${toWs}/` : ''}${newName}/` }),
            confirm: t('ws.move.confirm'),
          });
          if (!ok) return;
          body.workspace = toWs || null;
        }
        const owner = sForm.owner_id && !$('#settings-owner-field', detailEl).hidden ? Number(sForm.owner_id.value) : s.owner_id;
        if (owner !== s.owner_id) {
          const to = users.find((u) => u.id === owner);
          const ok = await confirmDialog({
            title: t('sites.transfer.title', { name: s.title || s.slug, email: to ? to.email : '' }),
            desc: t('sites.transfer.desc'),
            confirm: t('sites.transfer.confirm'),
          });
          if (!ok) return;
          body.owner_id = owner;
        }
        const submitter = $('button[type=submit]', sForm);
        submitter.disabled = true;
        try {
          const r = await api('PATCH', `/api/sites/${encodeURIComponent(s.slug)}`, body);
          if (body.workspace !== undefined && r && r.site) toast(t('ws.toast.moved', { space: r.site.workspace ? r.site.workspace.name : t('ws.personal') }));
          else if (body.slug && r && r.site) toast(t('sites.toast.renamed', { slug: r.site.slug }));
          else if (body.owner_id && r && r.site) toast(t('sites.toast.transferred', { email: r.site.owner_email || '' }));
          else toast(t('toast.settingsSaved'));
          if (r && r.site && detail.site && detail.site.slug === s.slug) {
            detail.site = r.site;
            if (body.slug || body.workspace !== undefined) { detail.filesFor = ''; frame.src = 'about:blank'; }
            fillDetailHead(r.site);
            fillSettings(r.site);
            applyDetailAccess(r.site);
          }
          reload();
        } catch (err) { toast(err.message, 'error'); } finally { submitter.disabled = false; }
      });
      $('#detail-delete', detailEl).addEventListener('click', () => detail.site && removeSite(detail.site));
    }

    /** Tras publicar/re-subir: refresca la lista y, si el detalle muestra ese sitio, su vista previa. */
    async function afterPublish(slug) {
      refreshUsage();
      await reload();
      if (detail.site && detail.site.slug === slug && detailEl.open) {
        detail.filesFor = '';
        frame.src = 'about:blank';
        onDetailTab(detailTabs.current);
      }
    }

    syncToolbar();
    persist();
    render();
    loadTrash();
    return {
      reload, render, afterPublish, openDetail, siteUrl, loadTrash, isAdmin,
      get all() { return all; },
      /** /admin: filtra la lista por dueño ("<id>") o workspace ("ws:<slug>"). */
      filterOwner(owner) { if (qEl) qEl.value = ''; setState({ owner, filter: 'all' }); },
      refreshToolbar() { syncToolbar(); render(); },
    };
  }
  // ---------- recolección de archivos ----------
  function ignored(path) {
    const parts = path.split('/');
    const name = parts[parts.length - 1];
    if (IGNORE_NAMES.has(name) || name.startsWith('._')) return true;
    return parts.slice(0, -1).some((p) => IGNORE_DIRS.has(p));
  }

  function readAllEntries(dirEntry) {
    const reader = dirEntry.createReader();
    const out = [];
    return new Promise((resolve, reject) => {
      const next = () => reader.readEntries((batch) => {
        if (!batch.length) resolve(out);
        else { out.push(...batch); next(); }
      }, reject);
      next();
    });
  }
  const entryFile = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));

  async function walk(entry, prefix, out) {
    if (entry.isFile) {
      const path = prefix + entry.name;
      if (!ignored(path)) out.push({ path, file: await entryFile(entry) });
    } else if (entry.isDirectory) {
      if (IGNORE_DIRS.has(entry.name)) return;
      const children = await readAllEntries(entry);
      for (const c of children) await walk(c, prefix + entry.name + '/', out);
    }
  }

  /** Devuelve { items: {path,file}[], name, kind: 'folder'|'files'|'zip'|'html' } */
  async function fromDataTransfer(dt) {
    const entries = [];
    if (dt.items && dt.items.length && typeof dt.items[0].webkitGetAsEntry === 'function') {
      for (const it of Array.from(dt.items)) {
        if (it.kind !== 'file') continue;
        const en = it.webkitGetAsEntry();
        if (en) entries.push(en);
      }
    }
    if (!entries.length) return fromFileList(dt.files, false);
    // Una sola carpeta soltada: rutas relativas a esa carpeta
    if (entries.length === 1 && entries[0].isDirectory) {
      const out = [];
      const children = await readAllEntries(entries[0]);
      for (const c of children) await walk(c, '', out);
      return classify(out, entries[0].name, true);
    }
    const out = [];
    for (const en of entries) await walk(en, '', out);
    const dirs = entries.filter((e) => e.isDirectory);
    return classify(out, dirs.length === 1 && entries.length === 1 ? dirs[0].name : null, false);
  }

  function fromFileList(fileList, isDirPick) {
    const files = Array.from(fileList || []);
    let rootName = null;
    const items = [];
    for (const f of files) {
      let path = f.webkitRelativePath || f.name;
      if (isDirPick && f.webkitRelativePath) {
        const i = path.indexOf('/');
        if (i > 0) { rootName = rootName || path.slice(0, i); path = path.slice(i + 1); }
      }
      if (!path || ignored(path)) continue;
      items.push({ path, file: f });
    }
    return classify(items, rootName, isDirPick);
  }

  function classify(items, folderName, isFolder) {
    if (!items.length) return { items, name: folderName || '', kind: 'files' };
    if (!isFolder && items.length === 1) {
      const n = items[0].file.name.toLowerCase();
      if (n.endsWith('.zip')) return { items, name: items[0].file.name, kind: 'zip' };
      if (n.endsWith('.html') || n.endsWith('.htm')) return { items, name: items[0].file.name, kind: 'html' };
      if (n.endsWith('.md') || n.endsWith('.markdown')) return { items, name: items[0].file.name, kind: 'md' };
    }
    let name = folderName;
    if (!name) {
      const html = items.find((i) => /\.html?$/i.test(i.path) && !/^index\.html?$/i.test(i.path.split('/').pop()));
      name = html ? html.file.name : (items.length === 1 ? items[0].file.name : '');
    }
    return { items, name: name || '', kind: isFolder ? 'folder' : 'files' };
  }

  // ---------- empaquetado y subida ----------
  async function buildPayload(sel, onStatus) {
    if (sel.kind === 'zip') return { blob: sel.items[0].file, type: 'application/zip' };
    if (sel.kind === 'html') return { blob: sel.items[0].file, type: 'text/html' };
    if (sel.kind === 'md') return { blob: sel.items[0].file, type: 'text/markdown', filename: sel.items[0].file.name };
    if (!window.fflate) throw new Error(t('err.fflate'));
    onStatus(t('publish.reading'));
    const tree = {};
    for (const it of sel.items) {
      const buf = new Uint8Array(await it.file.arrayBuffer());
      tree[it.path] = [buf, { level: STORE_EXT.test(it.path) ? 0 : 6, mtime: it.file.lastModified || Date.now() }];
    }
    onStatus(t('publish.compressing'));
    const zipped = await new Promise((resolve, reject) => {
      window.fflate.zip(tree, { level: 6 }, (err, data) => (err ? reject(err) : resolve(data)));
    });
    return { blob: new Blob([zipped], { type: 'application/zip' }), type: 'application/zip' };
  }

  /** opts: { title?, expires? ('' = conservar) } */
  function upload(slug, opts, payload, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const qs = new URLSearchParams();
      if (opts.title) qs.set('title', opts.title);
      if (opts.expires) qs.set('expires', opts.expires);
      if (opts.workspace) qs.set('workspace', opts.workspace);
      if (payload.filename) qs.set('filename', payload.filename);
      const q = qs.toString() ? `?${qs}` : '';
      xhr.open('POST', `/api/sites/${encodeURIComponent(slug)}/deploy${q}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', payload.type);
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.upload.onload = () => onProgress(1, true);
      xhr.onerror = () => reject(new Error(t('err.uploadNetwork')));
      xhr.onabort = () => reject(new Error(t('err.uploadAborted')));
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch { /* no JSON */ }
        if (xhr.status === 401) { location.href = '/login?next=/'; return reject(new Error(t('err.session'))); }
        if (xhr.status === 413) return reject(new Error((data && data.error) || t('err.overLimit', { mb: MAX_MB })));
        if (xhr.status >= 200 && xhr.status < 300 && data) resolve(data);
        else reject(new Error((data && data.error) || t('err.publishStatus', { status: xhr.status })));
      };
      xhr.send(payload.blob);
    });
  }

  async function deploy(sel, slug, opts, ui) {
    const payload = await buildPayload(sel, (msg) => ui.status(msg, null));
    if (payload.blob.size > MAX_BYTES) {
      throw new Error(t('err.packageTooLarge', { size: fmtBytes(payload.blob.size), mb: MAX_MB }));
    }
    ui.status(t('publish.uploading', { size: fmtBytes(payload.blob.size) }), 0);
    return upload(slug, opts, payload, (p, done) => {
      if (done) ui.status(t('publish.processing'), null);
      else ui.status(t('publish.uploadingPct', { size: fmtBytes(payload.blob.size), pct: Math.round(p * 100) }), p);
    });
  }

  // ---------- publicar (diálogo "Nuevo sitio" / "Re-subir" + soltar en cualquier parte) ----------
  function initPublisher({ data, getSites, onPublished, dropAnywhere, workspace: initialSpace = null }) {
    const dlg = document.getElementById('publish');
    if (!dlg) return null;
    const user = data.user || {};
    // Publicar en un workspace: /s/<ws>/<nombre>/ (deploy con ?workspace=). Espacios posibles: Personal + los
    // workspaces donde soy editor o dueño (el admin, todos). Por defecto el actual; si ahí soy lector, Personal.
    const pubSpaces = (Array.isArray(data.workspaces) ? data.workspaces : []).filter((w) => user.role === 'admin' || (ROLE_RANK[w.role] || 0) >= 2);
    const defaultSpace = initialSpace && pubSpaces.some((w) => w.slug === initialSpace) ? initialSpace : null;
    let workspace = defaultSpace;
    const wsInfo = () => (workspace ? pubSpaces.find((w) => w.slug === workspace) : null);
    const spaceField = $('#stage-space-field', dlg);
    const spaceSel = $('#stage-space', dlg);
    if (spaceSel) {
      spaceSel.innerHTML = [`<option value="">${esc(t('ws.personal'))}</option>`, ...pubSpaces.map((w) => `<option value="${esc(w.slug)}">${esc(w.name)}</option>`)].join('');
      spaceSel.addEventListener('change', () => { workspace = spaceSel.value || null; setMode(target); checkSlug(); });
    }
    const prefixEl = $('#stage-slug-prefix', dlg);
    const base = (data.publicUrl || location.origin).replace(/\/+$/, '');
    if (Number(data.maxUploadMb) > 0) { MAX_MB = Number(data.maxUploadMb); MAX_BYTES = MAX_MB * 1024 * 1024; }

    const titleEl = $('#publish-title', dlg);
    const subEl = $('#publish-sub', dlg);
    const pickStep = $('#publish-pick', dlg);
    const dropArea = $('#publish-drop', dlg);
    const expSel = $('#stage-expires', dlg);
    const expKeep = $('#stage-expires-keep', dlg);
    const expDefault = (expSel && expSel.dataset.default) || 'never';
    const pickDir = $('#pick-dir', dlg);
    const pickFiles = $('#pick-files', dlg);
    const stage = $('#stage', dlg);
    const slugIn = $('#stage-slug', dlg);
    const titleIn = $('#stage-title', dlg);
    const warn = $('#stage-warn', dlg);
    const submit = $('#stage-submit', dlg);
    const prog = $('#stage-progress', dlg);
    const progFill = $('#stage-progress-fill', dlg);
    const progLabel = $('#stage-progress-label', dlg);
    const result = $('#result', dlg);
    const resultLink = $('#result-link', dlg);
    const resultOpen = $('#result-open', dlg);
    const overlay = document.getElementById('drop-overlay');

    let expTouched = false;
    let lastUrl = '';
    let lastRef = '';
    let current = null;   // selección pendiente
    let target = null;    // sitio a reemplazar (modo re-subir)
    let busy = false;

    const ui = {
      status(msg, p) {
        prog.hidden = false;
        progLabel.textContent = msg;
        prog.classList.toggle('is-indeterminate', p === null);
        if (p !== null) progFill.style.width = `${Math.round(p * 100)}%`;
      },
    };

    function setBusy(b) {
      busy = b;
      dlg.dataset.busy = b ? '1' : '';
      submit.disabled = b;
      titleIn.disabled = b; if (expSel) expSel.disabled = b;
      slugIn.disabled = b;
      $('#stage-cancel', dlg).disabled = b;
      $('#stage-change', dlg).disabled = b;
    }

    function showStep(step) {
      pickStep.hidden = step !== 'pick';
      stage.hidden = step !== 'stage';
      result.hidden = step !== 'result';
    }

    function setMode(tgt) {
      target = tgt || null;
      titleEl.textContent = target ? t('publish.titleReplace') : t('publish.titleNew');
      subEl.textContent = target ? t('publish.subReplace', { slug: target.slug })
        : wsInfo() ? t('ws.publishTo', { name: wsInfo().name }) : t('publish.subNew');
      submit.textContent = target ? t('publish.replace') : t('publish.submit');
      slugIn.readOnly = !!target;
      const ws = target ? (target.workspace ? target.workspace.slug : '') : workspace;
      if (prefixEl) prefixEl.textContent = ws ? `/s/${ws}/` : '/s/';
      // El selector de espacio solo tiene sentido al crear y si hay más de un sitio donde publicar
      if (spaceField) spaceField.hidden = !!target || !pubSpaces.length;
      if (spaceSel) spaceSel.value = workspace || '';
    }
    /** Referencia completa del nombre escrito ("demo" o "equipo/demo"). */
    const refFor = (name) => (target ? target.slug : workspace ? `${workspace}/${name}` : name);

    // Si el slug ya existe, por defecto se conserva su expiración actual
    function syncExpiry(existing) {
      if (!expSel || !expKeep) return;
      expKeep.hidden = !existing; expKeep.disabled = !existing;
      if (existing && !expTouched) expSel.value = '';
      else if (!existing && expSel.value === '') expSel.value = expDefault;
    }

    function checkSlug() {
      const slug = slugIn.value.trim();
      if (!slug || !SLUG_RE.test(slug)) syncExpiry(null);
      if (!slug) { warn.hidden = true; return; }
      if (!SLUG_RE.test(slug)) {
        warn.hidden = false;
        warn.textContent = t('publish.slugInvalid');
        return;
      }
      const ref = refFor(slug);
      const existing = getSites().find((s) => s.slug === ref);
      syncExpiry(existing);
      if (existing) {
        warn.hidden = false;
        warn.textContent = existing.workspace || existing.owner_id === user.id || !existing.owner_email
          ? t('publish.willReplace', { name: existing.title || existing.slug, slug })
          : t('publish.willReplaceOwned', { name: existing.title || existing.slug, slug, owner: existing.owner_email });
      } else warn.hidden = true;
    }

    function showSelection(sel) {
      if (!sel.items.length) { toast(t('publish.noFiles'), 'error'); return; }
      current = sel;
      const total = sel.items.reduce((a, i) => a + i.file.size, 0);
      const kindLabel = t(`kind.${sel.kind}`);
      $('#stage-name', dlg).textContent = sel.name || (sel.items.length === 1 ? sel.items[0].file.name : tp('count.files', sel.items.length));
      const count = sel.kind === 'zip' ? t('publish.unzipped') : tp('count.files', sel.items.length);
      $('#stage-info', dlg).textContent = `${kindLabel} · ${count} · ${fmtBytes(total)}`;
      $('.selection-icon', dlg).innerHTML = icon(sel.kind === 'folder' ? 'folder' : 'file');
      const hasIndex = sel.kind === 'zip' || sel.kind === 'html' || sel.kind === 'md'
        || sel.items.some((i) => /^(index\.html?|index\.md|readme\.md)$/i.test(i.path))
        || sel.items.filter((i) => /\.(html?|md)$/i.test(i.path)).length === 1;
      if (!hasIndex && sel.items.length) toast(t('publish.noIndex'), 'error');
      if ((sel.kind === 'zip' || sel.kind === 'html' || sel.kind === 'md') && total > MAX_BYTES) toast(t('err.fileTooLarge', { size: fmtBytes(total), mb: MAX_MB }), 'error');
      expTouched = false;
      if (target) {
        slugIn.value = siteName(target);
        titleIn.value = target.title || '';
      } else {
        slugIn.value = slugify(sel.name) || '';
        titleIn.value = '';
        if (expSel) expSel.value = expDefault;
      }
      prog.hidden = true; progFill.style.width = '0';
      showStep('stage');
      checkSlug();
      if (target) titleIn.focus();
      else { slugIn.focus(); slugIn.select(); }
    }

    function resetSelection() {
      current = null;
      prog.hidden = true;
      pickDir.value = ''; pickFiles.value = '';
    }

    function showResult(url) {
      lastUrl = url;
      resultLink.href = url; resultLink.textContent = url; resultOpen.href = url;
      $('#result-new', dlg).hidden = !!target;
      showStep('result');
      resultOpen.focus();
    }

    async function runDeploy(sel, slug, opts) {
      setBusy(true);
      try {
        const r = await deploy(sel, slug, opts, ui);
        const ref = (r.site && r.site.slug) || (opts.workspace ? `${opts.workspace}/${slug}` : slug);
        const url = r.url || `${base}/s/${sitePath(ref)}/`;
        lastRef = ref;
        resetSelection();
        showResult(url);
        toast(target ? t('toast.replaced') : t('toast.published'));
        if (onPublished) onPublished(ref);
      } catch (err) {
        toast(err && err.message ? err.message : t('err.publish'), 'error');
        prog.hidden = true;
      } finally {
        setBusy(false);
      }
    }

    function open(tgt, sel) {
      if (busy) { if (!dlg.open) dlg.showModal(); toast(t('publish.wait'), 'error'); return; }
      if (!tgt && !dlg.open) workspace = defaultSpace;
      setMode(tgt);
      resetSelection();
      showStep('pick');
      if (!dlg.open) dlg.showModal();
      if (sel) showSelection(sel);
      else $('#btn-pick-dir', dlg).focus();
    }

    stage.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!current || busy) return;
      const opts = { title: titleIn.value.trim(), expires: expSel ? expSel.value : '' };
      // Re-subir: la referencia completa del sitio (puede llevar "ws/"); nuevo: el nombre (+ ?workspace=)
      if (target) { runDeploy(current, target.slug, opts); return; }
      const slug = slugIn.value.trim();
      if (!SLUG_RE.test(slug)) { checkSlug(); slugIn.focus(); return; }
      runDeploy(current, slug, { ...opts, workspace: workspace || '' });
    });
    slugIn.addEventListener('input', () => {
      const cleaned = slugIn.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);
      if (cleaned !== slugIn.value) slugIn.value = cleaned;
      checkSlug();
    });
    slugIn.addEventListener('blur', () => { if (!slugIn.readOnly) { slugIn.value = slugIn.value.replace(/^-+|-+$/g, ''); checkSlug(); } });
    $('#stage-cancel', dlg).addEventListener('click', () => dlg.close('cancel'));
    $('#stage-change', dlg).addEventListener('click', () => { resetSelection(); showStep('pick'); $('#btn-pick-dir', dlg).focus(); });
    if (expSel) expSel.addEventListener('change', () => { expTouched = true; });

    $('#btn-pick-dir', dlg).addEventListener('click', () => pickDir.click());
    $('#btn-pick-files', dlg).addEventListener('click', () => pickFiles.click());
    pickDir.addEventListener('change', () => { if (pickDir.files.length) showSelection(fromFileList(pickDir.files, true)); });
    pickFiles.addEventListener('change', () => { if (pickFiles.files.length) showSelection(fromFileList(pickFiles.files, false)); });

    $('#result-copy', dlg).addEventListener('click', () => copyText(resultLink.href));
    $('#result-qr', dlg).addEventListener('click', () => openQr(lastUrl || resultLink.href, fileSafe(lastRef)));
    $('#result-new', dlg).addEventListener('click', () => open(null));
    dlg.addEventListener('close', () => { if (!busy) { resetSelection(); showStep('pick'); } });

    // Arrastrar y soltar: dentro del diálogo, o en cualquier parte de la página (dashboard)
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    const otherModal = () => $$('dialog[open]').some((d) => d !== dlg);
    function setOver(on) {
      if (dlg.open) { dropArea.classList.toggle('is-over', on && !pickStep.hidden); if (overlay) overlay.hidden = true; }
      else if (overlay && dropAnywhere && !otherModal()) overlay.hidden = !on;
    }
    window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; setOver(true); });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const accept = dlg.open ? !busy : dropAnywhere && !otherModal();
      e.dataTransfer.dropEffect = accept ? 'copy' : 'none';
    });
    window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setOver(false); });
    window.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0; setOver(false);
      if (!dlg.open && (!dropAnywhere || otherModal())) return;
      if (busy) { toast(t('publish.wait'), 'error'); return; }
      try {
        const sel = await fromDataTransfer(e.dataTransfer);
        if (dlg.open) { if (!result.hidden) setMode(null); showSelection(sel); }
        else open(null, sel);
      } catch (err) {
        toast(t('err.dropRead', { error: err && err.message ? err.message : err }), 'error');
      }
    });

    return { openNew: () => open(null), openReplace: (s) => open(s) };
  }

  // ---------- página: dashboard ----------
  function initDashboard() {
    const data = readData();
    let sites = null;
    const ws = data.workspace ? (Array.isArray(data.workspaces) ? data.workspaces : []).find((w) => w.slug === data.workspace) : null;
    // ¿Puedo publicar en el espacio que estoy viendo? (Personal: siempre). El diálogo existe siempre: un lector
    // publica en otro espacio con el selector «Espacio».
    const canPublishHere = (ROLE_RANK[data.role] || 0) >= 2;
    const publisher = initPublisher({
      data,
      getSites: () => (sites ? sites.all : []),
      onPublished: (slug) => sites && sites.afterPublish(slug),
      dropAnywhere: true,
      workspace: ws ? ws.slug : null,
    });
    sites = makeSitesList({ data, mode: 'dashboard', publisher, onNew: publisher && canPublishHere ? () => publisher.openNew() : null });
    const membersBtn = $('#btn-members');
    if (membersBtn && ws) membersBtn.addEventListener('click', () => openMembers(ws, { manage: (data.user || {}).role === 'admin' }));

    // «Nuevo sitio» (barra lateral y barra superior) y la búsqueda: aquí no navegan, actúan
    $$('.js-new-site').forEach((a) => a.addEventListener('click', (e) => {
      if (!publisher) return;
      e.preventDefault();
      const sb = document.getElementById('sidebar');
      if (sb && sb.classList.contains('is-open')) $('#nav-close').click();
      publisher.openNew();
    }));
    $$('.js-search').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); $('#sites-q').focus(); }));
    // Llegada desde otra página: /?workspace=x#new abre el diálogo; #search enfoca el buscador
    const hash = location.hash;
    if (hash === '#new' || hash === '#search') {
      try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignora */ }
      if (hash === '#new' && publisher) publisher.openNew();
      else if (hash === '#search') $('#sites-q').focus();
    }

    // Atajos: "/" busca, "n" nuevo sitio
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(document.activeElement) || anyModalOpen() || activeMenu) return;
      if (e.key === '/') { e.preventDefault(); $('#sites-q').focus(); }
      else if ((e.key === 'n' || e.key === 'N') && publisher) { e.preventDefault(); publisher.openNew(); }
    });
  }

  // ---------- miembros de un workspace (lectura para miembros; gestión para el admin) ----------
  const ROLES = ['owner', 'editor', 'viewer'];
  const roleOptions = (sel) => ROLES.map((r) => `<option value="${r}"${r === sel ? ' selected' : ''}>${esc(roleLabel(r))}</option>`).join('');
  /** opts: { manage: bool (admin), users?: [{email}] (sugerencias), onChange?: () => void } */
  function openMembers(ws, opts = {}) {
    const d = ensureDialog('members-dialog', 'dialog dialog-md', `<div class="dialog-head"><div class="min0"><h2 class="dialog-title" id="members-dialog-title"></h2><p class="dialog-desc">${esc(t('ws.members.desc'))}</p></div>${dlgClose()}</div>
  <div class="dialog-body stack">
    <p class="panel-note" id="members-count" aria-live="polite"></p>
    <ul class="member-list" id="members-list"></ul>
    <form class="member-add" id="members-add" novalidate hidden>
      <p class="label" id="members-add-label">${esc(t('ws.members.addLabel'))}</p>
      <div class="member-add-row" role="group" aria-labelledby="members-add-label">
        <label class="field grow"><span class="sr-only">${esc(t('ws.members.email'))}</span><input type="email" name="email" required autocomplete="off" list="members-emails" placeholder="${esc(t('ws.members.email'))}" spellcheck="false" autocapitalize="off"></label>
        <label class="field"><span class="sr-only">${esc(t('ws.members.role'))}</span><select name="role">${roleOptions('editor')}</select></label>
        <button type="submit" class="btn btn-primary">${icon('plus')}<span>${esc(t('ws.members.add'))}</span></button>
      </div>
      <datalist id="members-emails"></datalist>
      <p class="hint members-invite">${esc(t('invite.noAccount'))} <button type="button" class="link-btn" id="members-invite">${esc(t('invite.inviteLink'))}</button></p>
    </form>
  </div>`);
    const listEl = $('#members-list', d);
    const addForm = $('#members-add', d);
    const st = { ws, manage: !!opts.manage, members: [], onChange: opts.onChange || null };
    d._members = st;
    $('#members-dialog-title', d).textContent = t('ws.members.title', { name: ws.name });
    addForm.hidden = !st.manage;
    addForm.reset();
    $('#members-emails', d).innerHTML = (opts.users || []).map((u) => `<option value="${esc(u.email)}"></option>`).join('');

    function paint() {
      const ms = st.members;
      $('#members-count', d).textContent = tp('ws.members.count', ms.length);
      if (!ms.length) { listEl.innerHTML = `<li class="empty-inline">${esc(t('ws.members.empty'))}</li>`; return; }
      listEl.innerHTML = ms.map((m) => `<li class="member" data-uid="${esc(m.user_id)}">
  ${avatarHtml({ id: m.user_id, avatar: m.avatar }, 32)}
  <div class="cell-name grow"><span class="member-name ellipsis">${esc(m.name || m.email)}</span>${m.name ? `<span class="cell-slug">${esc(m.email)}</span>` : ''}</div>
  ${st.manage
    ? `<select class="member-role" aria-label="${esc(t('ws.members.roleFor', { email: m.email }))}">${roleOptions(m.role)}</select>
  <button type="button" class="btn btn-ghost btn-icon btn-sm" data-remove aria-label="${esc(t('ws.members.removeAria', { email: m.email }))}" title="${esc(t('ws.members.removeAria', { email: m.email }))}">${icon('x')}</button>`
    : `<span class="role-pill" data-role="${esc(m.role)}" title="${esc(t(`ws.roleDesc.${m.role}`))}">${esc(roleLabel(m.role))}</span>`}
</li>`).join('');
    }
    function setMembers(list, changed = true) { st.members = Array.isArray(list) ? list : []; paint(); if (changed && st.onChange) st.onChange(st.members); }
    const base = `/api/workspaces/${encodeURIComponent(ws.slug)}`;
    if (!d._wired) {
      d._wired = true;
      // Delegación: los manejadores leen el estado actual del diálogo (d._members)
      listEl.addEventListener('change', async (e) => {
        const sel = e.target.closest('.member-role');
        const s = d._members;
        if (!sel || !s || !s.manage) return;
        const m = s.members.find((x) => String(x.user_id) === sel.closest('[data-uid]').dataset.uid);
        if (!m) return;
        sel.disabled = true;
        try {
          const r = await api('PUT', `/api/workspaces/${encodeURIComponent(s.ws.slug)}/members`, { email: m.email, role: sel.value });
          s.set(r.members);
          toast(t('ws.toast.roleChanged', { email: m.email }));
        } catch (err) { toast(err.message, 'error'); sel.value = m.role; sel.disabled = false; }
      });
      listEl.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-remove]');
        const s = d._members;
        if (!b || !s || !s.manage) return;
        const m = s.members.find((x) => String(x.user_id) === b.closest('[data-uid]').dataset.uid);
        if (!m) return;
        const ok = await confirmDialog({ title: t('ws.members.removeTitle', { email: m.email, name: s.ws.name }), desc: t('ws.members.removeDesc'), confirm: t('ws.members.removeConfirm'), danger: true });
        if (!ok) return;
        try {
          const r = await api('DELETE', `/api/workspaces/${encodeURIComponent(s.ws.slug)}/members/${encodeURIComponent(m.user_id)}`);
          s.set(r.members);
          toast(t('ws.toast.memberRemoved'));
        } catch (err) { toast(err.message, 'error'); }
      });
      addForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const s = d._members;
        if (!s || !s.manage || !addForm.reportValidity()) return;
        const email = addForm.email.value.trim();
        const btn = $('button[type=submit]', addForm);
        btn.disabled = true;
        try {
          const r = await api('PUT', `/api/workspaces/${encodeURIComponent(s.ws.slug)}/members`, { email, role: addForm.role.value });
          s.set(r.members);
          addForm.email.value = '';
          addForm.email.focus();
          toast(t('ws.toast.memberAdded', { email }));
        } catch (err) {
          // Sin cuenta: ofrecer invitarlo con el mismo workspace y rol
          if (err.code === 'err.userNotFound') inviteFromMembers(s, email);
          else toast(err.message, 'error');
        } finally { btn.disabled = false; }
      });
      $('#members-invite', d).addEventListener('click', () => { const s = d._members; if (s) inviteFromMembers(s, addForm.email.value.trim()); });
      const inviteFromMembers = (s, email) => openInvite({
        email,
        workspace: s.ws.slug,
        role: addForm.role.value,
        onDone: (r) => {
          if (r.existing) api('GET', `/api/workspaces/${encodeURIComponent(s.ws.slug)}`).then((x) => s.set(x.members)).catch(() => {});
          addForm.email.value = '';
        },
      });
    }
    st.set = setMembers;
    listEl.innerHTML = `<li class="file-size">${esc(t('loading'))}</li>`;
    $('#members-count', d).textContent = '';
    if (!d.open) d.showModal();
    (st.manage ? addForm.email : $('[data-close]', d)).focus();
    api('GET', base).then((r) => { if (d._members === st) setMembers(r.members, false); })
      .catch((err) => { listEl.innerHTML = `<li class="form-error">${esc(err.message)}</li>`; });
  }

  // ---------- invitaciones y enlaces (solo admin) ----------
  // ¿Hay proveedor de correo? (Admin → Correo). Se pregunta una vez por página.
  let mailState = null;
  function setMailState(m) { mailState = m ? { enabled: !!m.provider, provider: m.provider } : null; }
  async function mailOn() {
    if (!mailState) {
      try { setMailState((await api('GET', '/api/mail')).mail); } catch { mailState = { enabled: false, provider: null }; }
    }
    return mailState.enabled;
  }
  const accessText = (inv) => (inv.role === 'admin'
    ? t('role.admin')
    : inv.access.length ? inv.access.map((a) => `${a.name} · ${roleLabel(a.role)}`).join(', ') : t('invite.personalOnly'));

  /** Resultado con un enlace para copiar (invitar, enlace nuevo, restablecer contraseña). */
  function linkDialog({ title, lines = [], url, warn, again }) {
    const d = ensureDialog('link-dialog', 'dialog dialog-md', `<div class="dialog-head"><div class="min0"><h2 class="dialog-title result-head" id="link-dialog-title"></h2></div>${dlgClose()}</div>
  <div class="dialog-body stack">
    <div id="link-lines" class="stack-sm"></div>
    <div class="copy-field" id="link-field"><code class="mono" id="link-url"></code><button type="button" class="btn btn-sm" id="link-copy">${icon('copy')}<span>${esc(t('invite.copy'))}</span></button></div>
    <p class="note note-warn" id="link-warn">${icon('alert')}<span></span></p>
  </div>
  <div class="dialog-foot"><button type="button" class="btn" id="link-again" hidden></button><button type="button" class="btn btn-primary" data-close>${esc(t('invite.done'))}</button></div>`);
    if (!d._wired) {
      d._wired = true;
      $('#link-copy', d).addEventListener('click', () => copyText($('#link-url', d).textContent));
      $('#link-again', d).addEventListener('click', () => { const fn = d._again; d.close(); if (fn) fn(); });
      // El enlace es una llave: no se queda en el DOM
      d.addEventListener('close', () => { $('#link-url', d).textContent = ''; });
    }
    $('#link-dialog-title', d).innerHTML = `${icon('check', 18)}<span>${esc(title)}</span>`;
    $('#link-lines', d).innerHTML = lines.map((l) => `<p class="${l.error ? 'form-error' : 'muted'}">${esc(l.text)}</p>`).join('');
    $('#link-field', d).hidden = !url;
    $('#link-url', d).textContent = url || '';
    $('#link-warn', d).hidden = !warn;
    $('#link-warn span', d).textContent = warn || '';
    const ag = $('#link-again', d);
    ag.hidden = !again;
    ag.textContent = again ? again.label : '';
    d._again = again ? again.fn : null;
    if (!d.open) d.showModal();
    (url ? $('#link-copy', d) : $('[data-close].btn-primary', d)).focus();
  }
  /** Líneas del resultado según el correo: enviado, falló (con motivo) o no se pidió. */
  function mailLines(mail, email) {
    if (!mail) return [{ text: t('invite.copyToSend') }];
    if (mail.sent) return [{ text: t('invite.mailSent', { email }) }];
    return [{ text: t('invite.mailFailed', { reason: mail.error || '' }), error: true }, { text: t('invite.copyToSend') }];
  }
  const expiresLine = (iso) => t('invite.expiresAt', { date: fullDate(iso) });

  /** Diálogo «Invitar persona». opts: { email, workspace, role, onDone(result) } */
  async function openInvite(opts = {}) {
    const spaces = sidebarSpaces();
    const d = ensureDialog('invite-dialog', 'dialog dialog-md', `<form class="dialog-form" id="invite-form" novalidate>
  <div class="dialog-head"><div class="min0"><h2 class="dialog-title" id="invite-dialog-title">${esc(t('invite.title'))}</h2><p class="dialog-desc">${esc(t('invite.desc'))}</p></div>${dlgClose()}</div>
  <div class="dialog-body stack">
    <label class="field"><span>${esc(t('invite.email'))}</span><input type="email" name="email" required autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="${esc(t('invite.emailPh'))}"></label>
    <fieldset class="field invite-access" id="invite-access">
      <legend>${esc(t('invite.access'))}</legend>
      <div class="invite-rows" id="invite-rows"></div>
      <div class="invite-access-foot"><button type="button" class="btn btn-ghost btn-sm" id="invite-add">${icon('plus')}<span>${esc(t('invite.addWs'))}</span></button></div>
      <small class="hint" id="invite-access-hint"></small>
    </fieldset>
    <label class="check"><input type="checkbox" name="admin"><span>${esc(t('invite.admin'))}<small class="hint block">${esc(t('invite.adminHint'))}</small></span></label>
    <label class="check"><input type="checkbox" name="send"><span>${esc(t('invite.send'))}<small class="hint block" id="invite-send-hint"></small></span></label>
  </div>
  <div class="dialog-foot"><button type="button" class="btn" data-close>${esc(t('dlg.cancel'))}</button><button type="submit" class="btn btn-primary" id="invite-submit">${esc(t('invite.submit'))}</button></div>
</form>`);
    const f = $('#invite-form', d);
    const rowsEl = $('#invite-rows', d);
    const addBtn = $('#invite-add', d);
    const wsOptions = () => `<option value="">${esc(t('invite.pickWs'))}</option><option value="*">${esc(t('invite.allWs', { count: fmtNum(spaces.length) }))}</option>${
      spaces.map((w) => `<option value="${esc(w.slug)}">${esc(w.name)}</option>`).join('')}`;
    const rows = () => $$('.invite-row', rowsEl);
    function addRow(ws = '', role = 'editor') {
      const r = document.createElement('div');
      r.className = 'invite-row';
      r.innerHTML = `<label class="field grow"><span class="sr-only">${esc(t('invite.wsLabel'))}</span><select data-ws>${wsOptions()}</select></label>
<label class="field"><span class="sr-only">${esc(t('ws.members.role'))}</span><select data-role>${roleOptions(role)}</select></label>
<button type="button" class="btn btn-ghost btn-icon btn-sm" data-remove aria-label="${esc(t('invite.removeWs'))}" title="${esc(t('invite.removeWs'))}">${icon('x')}</button>`;
      $('[data-ws]', r).value = ws;
      rowsEl.appendChild(r);
      return r;
    }
    function sync() {
      const all = rows();
      const vals = all.map((r) => $('[data-ws]', r).value);
      const hasAll = vals.includes('*');
      // «Todos los workspaces» deja una sola fila; un workspace elegido no se ofrece en las otras
      if (hasAll && all.length > 1) all.forEach((r) => { if ($('[data-ws]', r).value !== '*') r.remove(); });
      rows().forEach((r) => {
        const own = $('[data-ws]', r).value;
        $$('[data-ws] option', r).forEach((o) => { o.disabled = !!o.value && o.value !== own && (vals.includes(o.value) || (o.value === '*' && rows().length > 1)); });
      });
      const used = rows().map((r) => $('[data-ws]', r).value).filter(Boolean).length;
      addBtn.hidden = hasAll || rows().length >= spaces.length || (rows().length > 0 && used < rows().length);
      const admin = f.admin.checked;
      $('#invite-access', d).disabled = admin;
      $('#invite-access', d).classList.toggle('is-off', admin);
      $('#invite-access-hint', d).textContent = admin ? t('invite.adminAccess') : !spaces.length ? t('invite.noWs') : used ? '' : t('invite.personalHint');
    }
    if (!d._wired) {
      d._wired = true;
      rowsEl.addEventListener('change', sync);
      rowsEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-remove]');
        if (!b) return;
        b.closest('.invite-row').remove();
        sync();
        (rows().length ? $('[data-ws]', rows()[rows().length - 1]) : addBtn).focus();
      });
      addBtn.addEventListener('click', () => { const r = addRow(); sync(); $('[data-ws]', r).focus(); });
      f.admin.addEventListener('change', sync);
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!f.reportValidity()) return;
        const email = f.email.value.trim();
        const admin = f.admin.checked;
        const workspaces = admin ? [] : rows().map((r) => ({ workspace: $('[data-ws]', r).value, role: $('[data-role]', r).value })).filter((x) => x.workspace);
        const btn = $('#invite-submit', d);
        btn.disabled = true;
        try {
          const r = await api('POST', '/api/invites', { email, admin, workspaces, send: f.send.checked && !f.send.disabled });
          const onDone = d._onDone;
          d.close();
          const again = { label: t('invite.another'), fn: () => openInvite({ onDone }) };
          if (r.existing) {
            linkDialog({ title: t('invite.existingTitle'), lines: [{ text: t('invite.existingDesc', { email, list: r.added.map((a) => `${a.name} (${roleLabel(a.role)})`).join(', ') }) }], again });
          } else {
            linkDialog({
              title: r.mail && r.mail.sent ? t('invite.sentTitle') : t('invite.createdTitle'),
              lines: [...mailLines(r.mail, email), { text: expiresLine(r.invite.expires_at) }],
              url: r.url,
              warn: t('invite.linkWarn'),
              again,
            });
          }
          if (onDone) onDone(r);
        } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
      });
    }
    d._onDone = opts.onDone || null;
    f.reset();
    rowsEl.innerHTML = '';
    if (spaces.length) addRow(opts.workspace || '', opts.role || 'editor');
    f.email.value = opts.email || '';
    $('#invite-access', d).hidden = !spaces.length;
    const on = await mailOn();
    f.send.checked = on;
    f.send.disabled = !on;
    $('#invite-send-hint', d).textContent = on ? t('invite.sendHint') : t('invite.noMail');
    sync();
    if (!d.open) d.showModal();
    (f.email.value ? (rows()[0] ? $('[data-ws]', rows()[0]) : f.email) : f.email).focus();
  }

  /** Enlace nuevo (y opcionalmente reenviar el correo) de una invitación pendiente o caducada. */
  async function renewInvite(inv, send, onDone) {
    try {
      const r = await api('POST', `/api/invites/${encodeURIComponent(inv.id)}/renew`, { send });
      linkDialog({
        title: send && r.mail && r.mail.sent ? t('invite.resentTitle') : t('invite.renewedTitle'),
        lines: [...(send ? mailLines(r.mail, inv.email) : [{ text: t('invite.renewedDesc') }]), { text: expiresLine(r.invite.expires_at) }],
        url: r.url,
        warn: t('invite.linkWarn'),
      });
      if (onDone) onDone();
    } catch (err) { toast(err.message, 'error'); }
  }

  /** Admin → Usuarios → «Restablecer contraseña»: enlace de 1 h para copiar (y por correo si hay). */
  async function resetLink(u) {
    const on = await mailOn();
    const ok = await confirmDialog({ title: t('resetLink.title', { email: u.email }), desc: t(on ? 'resetLink.descMail' : 'resetLink.desc'), confirm: t('resetLink.confirm') });
    if (!ok) return;
    try {
      const r = await api('POST', `/api/users/${encodeURIComponent(u.id)}/reset-link`, { send: on });
      linkDialog({
        title: t('resetLink.doneTitle'),
        lines: [...mailLines(r.mail, u.email), { text: expiresLine(r.expires_at) }],
        url: r.url,
        warn: t('resetLink.warn'),
      });
    } catch (err) { toast(err.message, 'error'); }
  }

  /** Admin → Correo: estado (Resend del entorno / SMTP / nada) y formulario SMTP. */
  // ---------- Administración → Almacenamiento ----------
  const GB = 1024 * 1024 * 1024;
  /** Texto y estado del uso de Mirage contra su tope (también lo usa Estadísticas). */
  function serverStorageHtml(st) {
    if (!st) return '';
    const used = st.limit ? t('storage.used', { used: fmtBytes(st.used), limit: fmtBytes(st.limit) }) : t('storage.usedNoLimit', { used: fmtBytes(st.used) });
    const pct = st.limit ? Math.min(100, (st.used / st.limit) * 100) : null;
    const msg = st.full ? t('storage.full') : st.warn ? (st.limit && st.used >= st.limit * 0.8 ? t('storage.warn') : t('storage.diskLowWarn')) : '';
    return `${msg ? `<p class="note ${st.full ? 'note-danger' : 'note-warn'}">${icon('alert')}<span>${esc(msg)}</span></p>` : ''}
      <p class="sm-head"><strong>${esc(used)}</strong>${pct !== null ? `<span class="muted">${Math.round(pct)}%</span>` : ''}</p>
      ${pct !== null ? `<div class="sm-bar${st.warn ? ' is-warn' : ''}" role="meter" aria-label="${esc(used)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><span class="sm-seg sm-live" style="width:${Math.max(0.6, pct).toFixed(2)}%"></span></div>` : ''}
      ${st.disk ? `<p class="muted small sm-disk">${esc(t('storage.disk', { free: fmtBytes(st.disk.free), total: fmtBytes(st.disk.total) }))}</p>` : ''}`;
  }
  function initStoragePanel(initial) {
    const box = $('#storage-status');
    const f = $('#storage-form');
    if (!box || !f) return;
    const gb = (b) => (b ? String(Number((b / GB).toFixed(3))) : '0'); // 0.005 GB = 5 MB
    function paint(st) {
      const key = (cls, label, v) => `<li><i class="${cls}"></i><span>${esc(label)}</span><span class="mono">${esc(fmtBytes(v))}</span></li>`;
      box.innerHTML = `<div class="panel">${serverStorageHtml(st)}<ul class="sm-keys">${key('sm-live', t('stats.storage.live'), st.live)}${key('sm-ver', t('stats.storage.versions'), st.versions)}${key('sm-trash', t('storage.trash'), st.trash)}</ul></div>`;
      f.limit_gb.value = gb(st.limit);
      f.reserve_gb.value = gb(st.reserve);
    }
    paint(initial || {});
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const num = (v) => Number(String(v).trim().replace(',', '.'));
      const lim = num(f.limit_gb.value || '0'), res = num(f.reserve_gb.value || '0');
      if (!Number.isFinite(lim) || lim < 0) { f.limit_gb.focus(); return toast(t('storage.invalid'), 'error'); }
      if (!Number.isFinite(res) || res < 0) { f.reserve_gb.focus(); return toast(t('storage.invalid'), 'error'); }
      const btn = $('button[type=submit]', f);
      btn.disabled = true;
      try {
        const r = await api('PUT', '/api/storage', { limit_mb: Math.round(lim * 1024), reserve_mb: Math.round(res * 1024) });
        paint(r.storage);
        toast(t('storage.saved'));
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  function initMailPanel(initial) {
    const box = $('#mail-status');
    const f = $('#smtp-form');
    if (!box || !f) return;
    let mail = initial || {};
    let dirty = false;
    function paint() {
      const r = mail.resend || {};
      const smtp = mail.smtp;
      let kind = 'ok';
      let text;
      if (mail.provider === 'resend') {
        if (r.from) text = t('mail.st.resend', { from: r.from });
        else { kind = 'warn'; text = t('mail.st.resendNoFrom'); }
      } else if (mail.provider === 'smtp') text = t('mail.st.smtp', { host: smtp.host, from: smtp.from });
      else { kind = 'warn'; text = t('mail.st.none'); }
      box.innerHTML = `<p class="note ${kind === 'warn' ? 'note-warn' : 'note-ok'}">${icon(kind === 'warn' ? 'alert' : 'check')}<span>${esc(text)}</span></p>${
        mail.smtpPassUnreadable ? `<p class="note note-warn">${icon('alert')}<span>${esc(t('mail.st.passUnreadable'))}</span></p>` : ''}`;
      $('#smtp-desc').textContent = mail.provider === 'resend' ? t('mail.smtp.descBackup') : t('mail.smtp.desc');
      f.host.value = smtp ? smtp.host : '';
      f.port.value = smtp ? smtp.port : '';
      f.security.value = smtp ? smtp.security : 'starttls';
      f.user.value = smtp ? smtp.user : '';
      f.from.value = smtp ? smtp.from : '';
      f.pass.value = '';
      f.pass.placeholder = smtp && smtp.hasPass ? '••••••••' : '';
      $('#smtp-pass-hint').textContent = smtp && smtp.hasPass ? t('mail.smtp.passKept') : '';
      $('#smtp-clear').hidden = !smtp;
      $('#mail-test').disabled = !mail.provider;
      dirty = false;
    }
    function set(m) { mail = m || {}; setMailState(mail); paint(); }
    f.addEventListener('input', () => { dirty = true; });
    // Puerto sugerido según la seguridad (si no se escribió uno)
    f.security.addEventListener('change', () => {
      if (!f.port.value || ['25', '465', '587'].includes(f.port.value)) f.port.value = f.security.value === 'tls' ? '465' : '587';
    });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const host = f.host.value.trim();
      if (!host) { f.host.focus(); toast(t('mail.smtp.needHost'), 'error'); return; }
      const body = { host, port: Number(f.port.value || 587), security: f.security.value, user: f.user.value.trim(), from: f.from.value.trim() };
      if (f.pass.value) body.pass = f.pass.value;
      const btn = $('button[type=submit]', f);
      btn.disabled = true;
      try {
        set((await api('PUT', '/api/mail', body)).mail);
        toast(t('mail.smtp.saved'));
      } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
    });
    $('#smtp-clear').addEventListener('click', async () => {
      const ok = await confirmDialog({ title: t('mail.smtp.clearTitle'), desc: t('mail.smtp.clearDesc'), confirm: t('mail.smtp.clear'), danger: true });
      if (!ok) return;
      try { set((await api('PUT', '/api/mail', { host: '' })).mail); toast(t('mail.smtp.cleared')); } catch (err) { toast(err.message, 'error'); }
    });
    $('#mail-test').addEventListener('click', async (e) => {
      if (dirty) { toast(t('mail.test.saveFirst'), 'error'); return; }
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const r = await api('POST', '/api/mail/test');
        toast(t('mail.test.sent', { email: r.to }));
      } catch (err) { toast(err.message, 'error', 9000); } finally { btn.disabled = !mail.provider; }
    });
    paint();
  }

  // ---------- página: tokens ----------
  // ---------- página: configuración (/settings/<sección>) ----------
  function initSettings() {
    const data = readData();
    if ($('#connect-tabs')) wireTabs($('#connect-tabs'));
    // Móvil: la fila de secciones hace scroll; que la actual quede a la vista
    const curTab = $('.settings-tab[aria-current]');
    if (curTab && curTab.parentElement.scrollWidth > curTab.parentElement.clientWidth) curTab.scrollIntoView({ block: 'nearest', inline: 'center' });
    if ($('#tokens-list')) initTokens(data);
    if ($('#password-form')) initPassword();
    initProfile(data.user || {});
    initPreferences();
  }

  /** Preferencias: tema (este navegador, al momento) e idioma (cuenta; recarga). */
  function initPreferences() {
    const th = $('#pref-theme');
    if (th) {
      const cur = $(`input[value="${getTheme()}"]`, th);
      if (cur) cur.checked = true;
      th.addEventListener('change', (e) => { if (e.target.name === 'theme') { setTheme(e.target.value); toast(t('settings.saved')); } });
    }
    const lc = $('#pref-locale');
    if (lc) lc.addEventListener('change', (e) => { if (e.target.name === 'locale') setLocale(e.target.value || null); });
  }

  function initTokens(data) {
    let tokens = Array.isArray(data.tokens) ? data.tokens : [];
    const listEl = $('#tokens-list');
    const dlg = $('#token-dialog');
    const form = $('#token-form');
    const created = $('#token-created');

    function render() {
      if (!tokens.length) {
        listEl.innerHTML = `<div class="empty"><span class="empty-icon">${icon('key', 20)}</span><p>${esc(t('tokens.empty'))}</p><button type="button" class="btn btn-primary" data-act="new">${icon('plus')}<span>${esc(t('tokens.new'))}</span></button></div>`;
        return;
      }
      listEl.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th scope="col">${esc(t('col.name'))}</th><th scope="col">${esc(t('tokens.col.access'))}</th><th scope="col" class="col-size">${esc(t('tokens.col.token'))}</th><th scope="col" class="col-updated">${esc(t('tokens.col.lastUsed'))}</th><th scope="col" class="col-size">${esc(t('tokens.col.created'))}</th><th scope="col" class="col-actions"><span class="sr-only">${esc(t('actions'))}</span></th></tr></thead><tbody>${
        tokens.map((tk) => `<tr data-id="${esc(tk.id)}">
  <td><strong style="font-weight:500">${esc(tk.name)}</strong></td>
  <td class="cell-meta">${tokenAccess(tk)}</td>
  <td class="mono cell-meta nowrap col-size">${esc(tk.prefix)}…</td>
  <td class="col-updated cell-meta nowrap" title="${esc(fullDate(tk.last_used))}">${tk.last_used ? esc(relTime(tk.last_used)) : esc(t('never'))}</td>
  <td class="col-size cell-meta nowrap" title="${esc(fullDate(tk.created_at))}">${esc(relTime(tk.created_at))}</td>
  <td class="col-actions"><button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="menu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('tokens.actionsFor', { name: tk.name }))}" title="${esc(t('actions'))}">${icon('more')}</button></td>
</tr>`).join('')}</tbody></table></div>`;
    }

    async function reload() {
      try { const r = await api('GET', '/api/tokens'); tokens = r.tokens || []; render(); } catch (e) { toast(e.message, 'error'); }
    }

    /** Alcance + caducidad de un token: "Solo publicar · Caduca el 12 ene 2027". */
    function tokenAccess(tk) {
      const scope = tk.scope === 'publish' ? 'publish' : 'full';
      const d = parseDate(tk.expires_at);
      const expired = d && d.getTime() <= Date.now();
      const exp = !d ? t('tokens.noExpiry') : expired ? t('tokens.expired') : t('tokens.expiresOn', { date: d.toLocaleDateString(LOCALE, { dateStyle: 'medium' }) });
      return `<span class="scope-tag${scope === 'publish' ? ' is-publish' : ''}">${esc(t(`tokens.scope.${scope}`))}</span><span class="status-sub${expired ? ' is-warn' : ''}" title="${esc(fullDate(tk.expires_at))}">${esc(exp)}</span>`;
    }

    function openDialog(tok) {
      form.reset();
      form.hidden = !!tok;
      created.hidden = !tok;
      if (tok) {
        $('#new-token-value').textContent = tok;
        $('#new-token-inline').textContent = tok;
        $('#new-token-mcp').textContent = tok;
      }
      if (!dlg.open) dlg.showModal();
      (tok ? $('#new-token-copy') : form.name).focus();
    }
    dlg.addEventListener('close', () => {
      // El token no se vuelve a mostrar: se borra del DOM al cerrar
      $('#new-token-value').textContent = '';
      $('#new-token-inline').textContent = '';
      $('#new-token-mcp').textContent = '';
    });
    $('#btn-new-token').addEventListener('click', () => openDialog(null));
    $('#new-token-copy').addEventListener('click', () => copyText($('#new-token-value').textContent));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = form.name.value.trim();
      if (!name) { form.name.focus(); return; }
      const btn = $('button[type=submit]', form);
      btn.disabled = true;
      try {
        const scopeEl = $('input[name=scope]:checked', form);
        const r = await api('POST', '/api/tokens', { name, scope: scopeEl ? scopeEl.value : 'publish', expires: form.expires ? form.expires.value : 'never' });
        if (Array.isArray(r.tokens)) { tokens = r.tokens; render(); } else reload();
        if (r.token) openDialog(r.token); else dlg.close();
        toast(t('toast.tokenCreated'));
      } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
    });

    async function revoke(tk) {
      const ok = await confirmDialog({
        title: t('revoke.title', { name: tk.name }),
        desc: t('revoke.desc'),
        confirm: t('revoke.confirm'),
        danger: true,
      });
      if (!ok) return;
      try {
        await api('DELETE', `/api/tokens/${encodeURIComponent(tk.id)}`);
        toast(t('toast.tokenRevoked'));
        reload();
      } catch (err) { toast(err.message, 'error'); }
    }

    const tokenItems = (tk) => [{ text: t('tokens.revokeItem'), icon: 'trash', danger: true, onSelect: () => revoke(tk) }];
    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'new') { openDialog(null); return; }
      const tk = tokens.find((x) => String(x.id) === btn.closest('tr').dataset.id);
      if (tk && btn.dataset.act === 'menu') toggleMenu(btn, () => tokenItems(tk), { align: 'end' });
    });
    listEl.addEventListener('keydown', (e) => {
      const btn = e.target.closest('[data-act=menu]');
      if (!btn || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      const tk = tokens.find((x) => String(x.id) === btn.closest('tr').dataset.id);
      if (!tk) return;
      e.preventDefault();
      openMenu(btn, tokenItems(tk), { align: 'end' });
    });

    render();
  }

  function initPassword() {
    $('#password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      if (f.password.value !== f.password2.value) { toast(t('password.mismatch'), 'error'); f.password2.focus(); return; }
      const btn = $('button[type=submit]', f);
      btn.disabled = true;
      try {
        await api('POST', '/api/me/password', { current: f.current.value, password: f.password.value, revokeTokens: f.revokeTokens.checked });
        f.reset();
        toast(t('toast.passwordUpdated'));
      } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
    });
  }

  // ---------- perfil (/settings) ----------
  function initProfile(user) {
    const f = $('#profile-form');
    if (!f) return;
    const preview = $('#avatar-preview');
    const pwField = $('#profile-pw-field');
    let saved = { name: user.name || '', email: user.email || '', avatar: user.avatar || null };
    const current = () => {
      const a = $('input[name=avatar]:checked', f), c = $('input[name=color]:checked', f);
      return a && c ? `${a.value}:${c.value}` : null;
    };
    function paint() {
      const v = current();
      const tmp = { id: user.id, avatar: v };
      if (preview) preview.innerHTML = avatarHtml(tmp, 72);
      // Las miniaturas del selector toman el color elegido
      const color = v ? v.split(':')[1] : resolveAvatar(user).color;
      $$('.av-opt .av', f).forEach((el) => el.setAttribute('data-avc', color));
    }
    const emailChanged = () => f.email.value.trim().toLowerCase() !== saved.email.toLowerCase();
    f.addEventListener('change', (e) => { if (e.target.name === 'avatar' || e.target.name === 'color') paint(); });
    f.email.addEventListener('input', () => { pwField.hidden = !emailChanged(); });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!f.email.reportValidity()) return;
      const body = { name: f.name.value.trim(), avatar: current() };
      if (emailChanged()) {
        if (!f.currentPassword.value) { toast(t('profile.needPassword'), 'error'); f.currentPassword.focus(); return; }
        body.email = f.email.value.trim();
        body.currentPassword = f.currentPassword.value;
      }
      const btn = $('button[type=submit]', f);
      btn.disabled = true;
      try {
        const r = await api('PATCH', '/api/me', body);
        const u = r.user || {};
        saved = { name: u.name || '', email: u.email || '', avatar: u.avatar || null };
        Object.assign(user, u);
        f.email.value = saved.email;
        f.currentPassword.value = '';
        pwField.hidden = true;
        // Barra lateral: avatar y email al día sin recargar
        const acc = document.getElementById('account-btn');
        if (acc) {
          const av = $('.av', acc);
          if (av) av.outerHTML = avatarHtml(u, 28);
          acc.dataset.email = u.email;
          const em = $('.account-email', acc);
          if (em) em.textContent = u.email;
        }
        toast(t('profile.saved'));
      } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
    });
  }

  // ---------- página: admin ----------
  function initAdmin() {
    const data = readData();
    const me = data.user || {};
    let users = Array.isArray(data.users) ? data.users : [];
    let usersTotal = null;
    let limitDefaults = { quota_mb: null, max_sites: null };
    const listEl = $('#users-list');
    let sites = null;
    const publisher = initPublisher({
      data,
      getSites: () => (sites ? sites.all : []),
      onPublished: (slug) => sites && sites.afterPublish(slug),
      dropAnywhere: false,
    });
    sites = makeSitesList({ data, mode: 'admin', publisher });

    const TAB_HASH = { users: '#usuarios', workspaces: '#workspaces', mail: '#correo', storage: '#almacenamiento' };
    const tabs = wireTabs($('#admin-tabs'), (id) => {
      try { history.replaceState(null, '', `${location.pathname}${location.search}${TAB_HASH[id] || ''}`); } catch { /* ignora */ }
    });
    if (location.hash === '#usuarios') tabs.select('users');
    else if (location.hash === '#workspaces') tabs.select('workspaces');
    else if (location.hash === '#correo') tabs.select('mail');
    else if (location.hash === '#almacenamiento') tabs.select('storage');
    // «Gestionar en Administración» desde la barra lateral estando ya en /admin: solo cambia el hash
    window.addEventListener('hashchange', () => { if (location.hash === '#workspaces') tabs.select('workspaces'); });

    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(document.activeElement) || anyModalOpen() || activeMenu) return;
      if (e.key === '/' && tabs.current === 'sites') { e.preventDefault(); $('#sites-q').focus(); }
    });

    function render() {
      $('#users-count').textContent = users.length ? String(users.length) : '';
      if (!users.length) { listEl.innerHTML = `<div class="empty-inline">${esc(t('users.empty'))}</div>`; return; }
      const counts = {};
      sites.all.forEach((s) => { counts[s.owner_id] = (counts[s.owner_id] || 0) + 1; });
      renderUsersTotal();
      listEl.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th scope="col">${esc(t('users.col.user'))}</th><th scope="col" class="col-role">${esc(t('users.col.role'))}</th><th scope="col" class="num col-views">${esc(t('users.col.sites'))}</th><th scope="col" class="col-usage">${esc(t('users.col.usage'))}</th><th scope="col" class="col-updated">${esc(t('users.col.joined'))}</th><th scope="col" class="col-actions"><span class="sr-only">${esc(t('actions'))}</span></th></tr></thead><tbody>${
        users.map((u) => {
          const self = u.id === me.id;
          return `<tr data-id="${esc(u.id)}">
  <td><div class="user-cell${u.disabled ? ' is-disabled' : ''}">${avatarHtml(u, 32)}<div class="cell-name"><span style="font-weight:500">${esc(u.name || u.email)}${self ? ` <span class="subtle small">${esc(t('users.you'))}</span>` : ''}${u.disabled ? ` <span class="ubadge">${esc(t('users.disabled'))}</span>` : ''}</span>${u.name ? `<span class="cell-slug">${esc(u.email)}</span>` : ''}</div></div></td>
  <td class="col-role cell-meta nowrap">${esc(t(u.role === 'admin' ? 'role.admin' : 'role.user'))}</td>
  <td class="num col-views">${esc(counts[u.id] || 0)}${u.usage && u.usage.max_sites ? `<span class="subtle"> / ${esc(fmtNum(u.usage.max_sites))}</span>` : ''}</td>
  <td class="col-usage">${userUsageCell(u)}</td>
  <td class="col-updated cell-meta nowrap" title="${esc(fullDate(u.created_at))}">${esc(relTime(u.created_at))}</td>
  <td class="col-actions"><button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="menu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('actionsFor', { name: u.email }))}" title="${esc(t('actions'))}">${icon('more')}</button></td>
</tr>`;
        }).join('')}</tbody></table></div>`;
    }

    async function reload() {
      try {
        const r = await api('GET', '/api/users');
        users = Array.isArray(r) ? r : (r.users || []);
        if (r.total) usersTotal = r.total;
        if (r.defaults) limitDefaults = r.defaults;
        render();
      } catch (e) { toast(e.message, 'error'); }
    }

    // ----- uso y límites -----
    function userUsageCell(u) {
      const us = u.usage;
      if (!us) return '<span class="subtle">—</span>';
      const pct = us.quota_bytes ? Math.min(100, (us.bytes / us.quota_bytes) * 100) : null;
      const text = us.quota_bytes ? t('usage.of', { used: fmtBytes(us.bytes), limit: fmtBytes(us.quota_bytes) }) : fmtBytes(us.bytes);
      return `<div class="usage-cell${pct !== null && pct > 90 ? ' is-warn' : ''}"><span class="cell-meta nowrap">${esc(text)}</span>${pct !== null ? `<div class="usage-bar" aria-hidden="true"><div class="usage-fill" style="width:${pct.toFixed(1)}%"></div></div>` : ''}</div>`;
    }
    function renderUsersTotal() {
      let el = document.getElementById('users-total');
      if (!usersTotal) { if (el) el.hidden = true; return; }
      if (!el) {
        el = document.createElement('p');
        el.id = 'users-total';
        el.className = 'users-total';
        listEl.parentNode.insertBefore(el, listEl);
      }
      el.hidden = false;
      el.textContent = t('users.total', { size: fmtBytes(usersTotal.bytes), sites: tp('usage.sites', usersTotal.sites) });
    }
    function editLimits(u) {
      limitsDialog({
        title: t('limits.title', { email: u.email }),
        lim: (u.usage && u.usage.limits) || {},
        async save(body) {
          await api('PATCH', `/api/users/${encodeURIComponent(u.id)}`, body);
          toast(t('toast.limitsSaved', { email: u.email }));
          await reload();
          if (u.id === me.id) refreshUsage();
        },
      });
    }
    /** Diálogo de cuota y máximo de sitios (usuarios y workspaces). save(body) lanza si falla. */
    function limitsDialog({ title, lim, save }) {
      const d = ensureDialog('limits-dialog', 'dialog dialog-sm', `<form class="dialog-form" novalidate>
  <div class="dialog-head"><div class="min0"><h2 class="dialog-title" id="limits-dialog-title"></h2><p class="dialog-desc">${esc(t('limits.desc'))}</p></div>${dlgClose()}</div>
  <div class="dialog-body stack">
    <label class="field"><span>${esc(t('limits.quota'))}</span><input type="number" name="quota_mb" min="0" step="1" inputmode="numeric" aria-describedby="limits-quota-hint"><small class="hint" id="limits-quota-hint"></small></label>
    <label class="field"><span>${esc(t('limits.maxSites'))}</span><input type="number" name="max_sites" min="0" step="1" inputmode="numeric" aria-describedby="limits-sites-hint"><small class="hint" id="limits-sites-hint"></small></label>
  </div>
  <div class="dialog-foot"><button type="button" class="btn" data-close>${esc(t('dlg.cancel'))}</button><button type="submit" class="btn btn-primary">${esc(t('limits.save'))}</button></div>
</form>`);
      const form = $('form', d);
      const def = (v, unit) => (v ? `${fmtNum(v)}${unit}` : t('limits.unlimited'));
      $('#limits-dialog-title', d).textContent = title;
      $('#limits-quota-hint', d).textContent = t('limits.default', { v: def(limitDefaults.quota_mb, ' MB') });
      $('#limits-sites-hint', d).textContent = t('limits.default', { v: def(limitDefaults.max_sites, '') });
      form.quota_mb.value = lim.quota_mb ?? '';
      form.max_sites.value = lim.max_sites ?? '';
      form.quota_mb.placeholder = def(limitDefaults.quota_mb, ' MB');
      form.max_sites.placeholder = def(limitDefaults.max_sites, '');
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (!form.reportValidity()) return;
        const num = (v) => (String(v).trim() === '' ? null : Math.floor(Number(v)));
        const body = { quota_mb: num(form.quota_mb.value), max_sites: num(form.max_sites.value) };
        const btn = $('button[type=submit]', form);
        btn.disabled = true;
        try {
          await save(body);
          d.close();
        } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
      };
      d.showModal();
      form.quota_mb.focus();
    }

    async function setRole(u, role) {
      try {
        await api('PATCH', `/api/users/${encodeURIComponent(u.id)}`, { role });
        toast(t('toast.roleUpdated', { email: u.email }));
        reload();
      } catch (err) { toast(err.message, 'error'); }
    }
    async function removeUser(u) {
      const n = sites.all.filter((s) => s.owner_id === u.id).length;
      const ok = await confirmDialog({
        title: t('deleteUser.title', { email: u.email }),
        desc: tp('deleteUser.desc', n),
        confirm: t('deleteUser.confirm'),
        danger: true,
        typeText: u.email,
      });
      if (!ok) return;
      try {
        await api('DELETE', `/api/users/${encodeURIComponent(u.id)}`);
        toast(t('toast.userDeleted'));
        users = users.filter((x) => x.id !== u.id);
        render();
        await sites.reload();
        reload();
        refreshUsage();
      } catch (err) { toast(err.message, 'error'); }
    }
    async function setDisabled(u, disabled) {
      if (disabled) {
        const ok = await confirmDialog({ title: t('disableUser.title', { email: u.email }), desc: t('disableUser.desc'), confirm: t('disableUser.confirm'), danger: true });
        if (!ok) return;
      }
      try {
        await api('PATCH', `/api/users/${encodeURIComponent(u.id)}`, { disabled });
        toast(t(disabled ? 'toast.userDisabled' : 'toast.userEnabled'));
        reload();
      } catch (err) { toast(err.message, 'error'); }
    }
    function userItems(u) {
      const self = u.id === me.id;
      return [
        u.role === 'admin'
          ? { text: t('users.removeAdmin'), icon: 'user', disabled: self, onSelect: () => setRole(u, 'user') }
          : { text: t('users.makeAdmin'), icon: 'shield', onSelect: () => setRole(u, 'admin') },
        { text: t('users.resetPassword'), icon: 'key', disabled: !!u.disabled, onSelect: () => resetLink(u) },
        u.disabled
          ? { text: t('users.enable'), icon: 'refresh', onSelect: () => setDisabled(u, false) }
          : { text: t('users.disable'), icon: 'lock', disabled: self, onSelect: () => setDisabled(u, true) },
        { text: t('users.limits'), icon: 'settings', onSelect: () => editLimits(u) },
        { sep: true },
        { text: t('users.delete'), icon: 'trash', danger: true, disabled: self, onSelect: () => removeUser(u) },
      ];
    }
    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act=menu]');
      if (!btn) return;
      const u = users.find((x) => String(x.id) === btn.closest('tr').dataset.id);
      if (u) toggleMenu(btn, () => userItems(u), { align: 'end' });
    });
    listEl.addEventListener('keydown', (e) => {
      const btn = e.target.closest('[data-act=menu]');
      if (!btn || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      const u = users.find((x) => String(x.id) === btn.closest('tr').dataset.id);
      if (!u) return;
      e.preventDefault();
      openMenu(btn, userItems(u), { align: 'end' });
    });

    // ----- invitaciones -----
    let invites = Array.isArray(data.invites) ? data.invites : [];
    setMailState(data.mail);
    const invEl = $('#invites-list');
    async function reloadInvites() {
      try { invites = (await api('GET', '/api/invites')).invites || []; renderInvites(); } catch (err) { toast(err.message, 'error'); }
    }
    function inviteStatus(inv) {
      if (inv.status === 'accepted') return `<span class="ubadge is-ok">${esc(t('invite.st.accepted'))}</span>`;
      if (inv.status === 'expired') return `<span class="ubadge is-warn">${esc(t('invite.st.expired'))}</span>`;
      return `<span class="cell-meta nowrap" title="${esc(fullDate(inv.expires_at))}">${esc(t('invite.st.expires', { when: relTime(inv.expires_at) }))}</span>`;
    }
    function renderInvites() {
      if (!invEl) return;
      if (!invites.length) { invEl.innerHTML = ''; return; }
      invEl.innerHTML = `<div class="invites-block"><h2 class="section-title">${esc(t('invite.listTitle'))} <span class="tab-count">${esc(fmtNum(invites.filter((i) => i.status !== 'accepted').length) || '')}</span></h2>
<div class="table-wrap"><table class="table"><thead><tr><th scope="col">${esc(t('invite.col.email'))}</th><th scope="col" class="col-access">${esc(t('invite.col.access'))}</th><th scope="col" class="col-status">${esc(t('invite.col.status'))}</th><th scope="col" class="col-updated">${esc(t('invite.col.by'))}</th><th scope="col" class="col-actions"><span class="sr-only">${esc(t('actions'))}</span></th></tr></thead><tbody>${
        invites.map((inv) => `<tr data-inv="${esc(inv.id)}"${inv.status === 'accepted' ? ' class="is-muted"' : ''}>
  <td><div class="cell-name inv-cell"><span class="ellipsis" style="font-weight:500">${esc(inv.email)}</span><span class="inv-st-m">${inviteStatus(inv)}</span></div></td>
  <td class="col-access cell-meta"><span class="ellipsis-2">${esc(accessText(inv))}</span></td>
  <td class="col-status">${inviteStatus(inv)}</td>
  <td class="col-updated cell-meta nowrap" title="${esc(fullDate(inv.created_at))}">${esc(inv.invited_by ? (inv.invited_by.name || inv.invited_by.email) : '—')}</td>
  <td class="col-actions">${inv.status === 'accepted' ? '' : `<button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="inv-menu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('actionsFor', { name: inv.email }))}" title="${esc(t('actions'))}">${icon('more')}</button>`}</td>
</tr>`).join('')}</tbody></table></div></div>`;
    }
    function inviteItems(inv) {
      const on = !!(mailState && mailState.enabled);
      return [
        { text: t('invite.menu.copyNew'), icon: 'link', onSelect: () => renewInvite(inv, false, reloadInvites) },
        ...(on ? [{ text: t('invite.menu.resend'), icon: 'mail', onSelect: () => renewInvite(inv, true, reloadInvites) }] : []),
        { sep: true },
        { text: t('invite.menu.revoke'), icon: 'x', danger: true, onSelect: () => revokeInvite(inv) },
      ];
    }
    async function revokeInvite(inv) {
      const ok = await confirmDialog({ title: t('invite.revokeTitle', { email: inv.email }), desc: t('invite.revokeDesc'), confirm: t('invite.menu.revoke'), danger: true });
      if (!ok) return;
      try {
        await api('DELETE', `/api/invites/${encodeURIComponent(inv.id)}`);
        toast(t('invite.revoked'));
        reloadInvites();
      } catch (err) { toast(err.message, 'error'); }
    }
    if (invEl) {
      const invOf = (b) => invites.find((x) => String(x.id) === b.closest('tr').dataset.inv);
      invEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-act=inv-menu]');
        const inv = b && invOf(b);
        if (inv) toggleMenu(b, () => inviteItems(inv), { align: 'end' });
      });
      invEl.addEventListener('keydown', (e) => {
        const b = e.target.closest('[data-act=inv-menu]');
        if (!b || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        const inv = invOf(b);
        if (!inv) return;
        e.preventDefault();
        openMenu(b, inviteItems(inv), { align: 'end', focusLast: e.key === 'ArrowUp' });
      });
    }
    const afterInvite = () => { reloadInvites(); reload(); };
    $('#btn-invite').addEventListener('click', () => openInvite({ onDone: afterInvite }));
    renderInvites();

    // ----- correo -----
    initMailPanel(data.mail);
    initStoragePanel(data.storage);

    // ----- workspaces -----
    const wsListEl = $('#ws-list');
    const wsCount = $('#ws-count');
    const wsAll = () => (Array.isArray(data.workspaces) ? data.workspaces : []);
    function renderWs() {
      const list = wsAll();
      if (wsCount) wsCount.textContent = list.length ? String(list.length) : '';
      if (!wsListEl) return;
      if (!list.length) {
        wsListEl.innerHTML = `<div class="empty"><span class="empty-icon">${icon('users', 20)}</span><p>${esc(t('ws.empty.admin'))}</p><button type="button" class="btn btn-primary" data-act="new-ws">${icon('plus')}<span>${esc(t('ws.form.titleNew'))}</span></button></div>`;
        return;
      }
      wsListEl.innerHTML = `<div class="table-wrap"><table class="table ws-table"><thead><tr><th scope="col">${esc(t('ws.col.name'))}</th><th scope="col" class="num col-ws-members">${esc(t('ws.col.members'))}</th><th scope="col" class="num">${esc(t('ws.col.sites'))}</th><th scope="col" class="col-usage">${esc(t('ws.col.usage'))}</th><th scope="col" class="col-actions"><span class="sr-only">${esc(t('actions'))}</span></th></tr></thead><tbody>${
        list.map((w) => `<tr data-ws="${esc(w.slug)}">
  <td><div class="cell-name"><button type="button" class="name-btn" data-act="ws-sites" title="${esc(t('ws.menu.open'))}">${esc(w.name)}</button><span class="cell-slug">/s/${esc(w.slug)}/</span></div></td>
  <td class="num col-ws-members"><button type="button" class="link-btn" data-act="ws-members" aria-label="${esc(t('ws.members.title', { name: w.name }))}">${esc(fmtNum(w.members || 0))}</button></td>
  <td class="num">${esc(fmtNum(w.sites || 0))}${w.usage && w.usage.max_sites ? `<span class="subtle"> / ${esc(fmtNum(w.usage.max_sites))}</span>` : ''}</td>
  <td class="col-usage">${userUsageCell(w)}</td>
  <td class="col-actions"><button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="ws-menu" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('actionsFor', { name: w.name }))}" title="${esc(t('actions'))}">${icon('more')}</button></td>
</tr>`).join('')}</tbody></table></div>`;
    }
    async function reloadWs() {
      try {
        const r = await api('GET', '/api/workspaces');
        data.workspaces = Array.isArray(r.workspaces) ? r.workspaces : [];
        renderWs();
        sites.refreshToolbar();
      } catch (e) { toast(e.message, 'error'); }
    }

    // Crear / editar: diálogo global de la barra lateral (openWsForm). La barra lateral la pinta el servidor,
    // así que tras guardar se recarga (el hash conserva la pestaña Workspaces).
    const openWs = (w) => openWsForm(w, { onSaved: () => { location.hash = 'workspaces'; location.reload(); } });
    const btnNewWs = $('#btn-new-ws');
    if (btnNewWs) btnNewWs.addEventListener('click', () => openWs(null));

    function wsLimits(w) {
      limitsDialog({
        title: t('ws.limits.title', { name: w.name }),
        lim: w.limits || {},
        async save(body) {
          await api('PATCH', `/api/workspaces/${encodeURIComponent(w.slug)}`, body);
          toast(t('toast.limitsSaved', { email: w.name }));
          await reloadWs();
        },
      });
    }
    async function removeWs(w) {
      const ok = await confirmDialog({
        title: t('ws.delete.title', { name: w.name }),
        desc: tp('ws.delete.desc', Number(w.sites) || 0),
        confirm: t('ws.delete.confirm'),
        danger: true,
        typeText: w.slug,
      });
      if (!ok) return;
      try {
        const r = await api('DELETE', `/api/workspaces/${encodeURIComponent(w.slug)}`);
        toast(tp('ws.toast.deleted', Number(r.trashed) || 0));
        await reloadWs();
        await sites.reload();
        sites.loadTrash();
        refreshUsage();
      } catch (err) { toast(err.message, 'error'); }
    }
    const wsMembers = (w) => openMembers(w, { manage: true, users: users.filter((u) => !u.disabled), onChange: () => reloadWs() });
    const wsSites = (w) => { tabs.select('sites'); sites.filterOwner(`ws:${w.slug}`); };
    const wsItems = (w) => [
      { text: t('ws.menu.members'), icon: 'users', hint: String(w.members || 0), onSelect: () => wsMembers(w) },
      { text: t('invite.toWs'), icon: 'mail', onSelect: () => openInvite({ workspace: w.slug, onDone: () => { afterInvite(); reloadWs(); } }) },
      { text: t('ws.menu.open'), icon: 'globe', onSelect: () => wsSites(w) },
      { text: t('ws.menu.settings'), icon: 'settings', onSelect: () => openWs(w) },
      { text: t('ws.menu.limits'), icon: 'layers', onSelect: () => wsLimits(w) },
      { sep: true },
      { text: t('ws.menu.delete'), icon: 'trash', danger: true, onSelect: () => removeWs(w) },
    ];
    if (wsListEl) {
      const wsOf = (el) => { const tr = el.closest('[data-ws]'); return tr && wsAll().find((x) => x.slug === tr.dataset.ws); };
      wsListEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        if (btn.dataset.act === 'new-ws') { openWs(null); return; }
        const w = wsOf(btn);
        if (!w) return;
        if (btn.dataset.act === 'ws-menu') toggleMenu(btn, () => wsItems(w), { align: 'end' });
        else if (btn.dataset.act === 'ws-members') wsMembers(w);
        else if (btn.dataset.act === 'ws-sites') wsSites(w);
      });
      wsListEl.addEventListener('keydown', (e) => {
        const btn = e.target.closest('[data-act=ws-menu]');
        if (!btn || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        const w = wsOf(btn);
        if (!w) return;
        e.preventDefault();
        openMenu(btn, wsItems(w), { align: 'end', focusLast: e.key === 'ArrowUp' });
      });
    }

    render();
    renderWs();
    reload(); // trae el uso por usuario y el total de la instancia
  }

  // ---------- página: login (selector ES / EN → cookie lang) ----------
  function initLogin() {
    $$('.lang-opt[data-lang]').forEach((b) => b.addEventListener('click', () => {
      if (b.getAttribute('aria-current') === 'true') return;
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `lang=${encodeURIComponent(b.dataset.lang)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
      location.reload();
    }));
  }

  // ---------- estadísticas ----------
  // /api/stats agrupa por día en la zona del navegador (tz = minutos respecto a UTC). Las gráficas son SVG a mano
  // (la CSP no permite librerías externas); cada una lleva aria-label con un resumen.
  const STATS_TZ = -new Date().getTimezoneOffset();
  const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const keyDate = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtDay = (k, o = { day: 'numeric', month: 'short' }) => keyDate(k).toLocaleDateString(LOCALE, o);
  const WEEK_START = LOCALE === 'en' ? 0 : 1; // domingo / lunes

  function statsQuery(q) {
    const p = new URLSearchParams();
    if (q.site) p.set('site', q.site);
    else if (q.workspace && q.workspace !== 'all') p.set('workspace', q.workspace);
    p.set('days', String(q.days || 30));
    p.set('tz', String(STATS_TZ));
    return `/api/stats?${p}`;
  }
  /** Valor de un día para una métrica: «all» = acciones (nuevos + publicaciones + cambios), sin vistas. */
  function metricOf(d, m) {
    if (!d) return 0;
    if (m === 'views') return d.views;
    if (m === 'publish') return d.create + d.publish;
    if (m === 'config') return d.config;
    return d.create + d.publish + d.config;
  }
  function daySummary(d) {
    if (!d || !(d.create + d.publish + d.config + d.views)) return t('stats.none');
    return [['create', d.create], ['publish', d.publish], ['config', d.config], ['views', d.views]]
      .filter(([, n]) => n > 0).map(([k, n]) => tp(`stats.n.${k}`, n)).join(' · ');
  }
  const dailyMap = (daily) => new Map(daily.map((d) => [d.day, d]));

  /** Mapa de calor tipo GitHub: `weeks` columnas × 7 días, terminando hoy. */
  function heatmapSvg(daily, metric, weeks = 53) {
    const map = dailyMap(daily);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const end = new Date(today);
    const start = new Date(today);
    start.setDate(start.getDate() - ((start.getDay() - WEEK_START + 7) % 7) - (weeks - 1) * 7);
    const C = 11, G = 3, S = C + G, LEFT = 30, TOP = 18;
    let max = 0;
    for (const d of map.values()) max = Math.max(max, metricOf(d, metric));
    const level = (v) => (v <= 0 || !max ? 0 : Math.min(4, Math.ceil((v / max) * 4)));
    let cells = '', months = '', total = 0, active = 0, lastMonth = -1;
    for (let w = 0; w < weeks; w++) {
      for (let i = 0; i < 7; i++) {
        const d = new Date(start); d.setDate(start.getDate() + w * 7 + i);
        if (d > end) break;
        const k = dayKey(d);
        const row = map.get(k);
        const v = metricOf(row, metric);
        total += v; if (v > 0) active++;
        if (i === 0 && d.getMonth() !== lastMonth && d.getDate() <= 7) {
          lastMonth = d.getMonth();
          if (w < weeks - 2) months += `<text x="${LEFT + w * S}" y="11" class="hm-txt">${esc(d.toLocaleDateString(LOCALE, { month: 'short' }))}</text>`;
        }
        cells += `<rect x="${LEFT + w * S}" y="${TOP + i * S}" width="${C}" height="${C}" rx="2" class="hm-l${level(v)}"><title>${esc(`${fmtDay(k, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}: ${daySummary(row)}`)}</title></rect>`;
      }
    }
    const dayNames = [0, 2, 4].map((i) => {
      const d = new Date(start); d.setDate(start.getDate() + i);
      return `<text x="0" y="${TOP + i * S + 9}" class="hm-txt">${esc(d.toLocaleDateString(LOCALE, { weekday: 'short' }))}</text>`;
    }).join('');
    const W = LEFT + weeks * S, H = TOP + 7 * S;
    const unit = metric === 'views' ? tp('stats.n.views', total) : metric === 'config' ? tp('stats.n.config', total) : tp('stats.n.publish', total).replace(/^\S+/, fmtNum(total));
    const summary = metric === 'all' ? `${fmtNum(total)} · ${active} d` : unit;
    const legend = `<div class="hm-legend" aria-hidden="true"><span>${esc(t('stats.less'))}</span>${[0, 1, 2, 3, 4].map((l) => `<svg width="11" height="11"><rect width="11" height="11" rx="2" class="hm-l${l}"/></svg>`).join('')}<span>${esc(t('stats.more'))}</span></div>`;
    return `<div class="hm-scroll"><svg class="heatmap" viewBox="0 0 ${W} ${H}" style="min-width:${W}px;max-width:${Math.round(W * 1.6)}px" role="img" aria-label="${esc(t('stats.heatmapLabel', { summary }))}">${months}${dayNames}${cells}</svg></div>${legend}`;
  }

  /** Barras apiladas por día (nuevos, publicaciones, cambios) + línea de vistas con su propia escala. */
  function dailyChart(daily, fromKey) {
    const map = dailyMap(daily);
    const days = [];
    const d = keyDate(fromKey);
    const today = dayKey(new Date());
    while (dayKey(d) <= today) { days.push(dayKey(d)); d.setDate(d.getDate() + 1); }
    const n = days.length || 1;
    const rows = days.map((k) => map.get(k) || { day: k, create: 0, publish: 0, config: 0, views: 0 });
    const maxA = Math.max(1, ...rows.map((r) => r.create + r.publish + r.config));
    const maxV = Math.max(1, ...rows.map((r) => r.views));
    const W = 1000, H = 200, bw = W / n, gap = n > 120 ? 0 : Math.min(4, bw * 0.25);
    let bars = '', pts = '';
    rows.forEach((r, i) => {
      let y = H;
      for (const [k, cls] of [['create', 'dc-create'], ['publish', 'dc-publish'], ['config', 'dc-config']]) {
        if (!r[k]) continue;
        const h = (r[k] / maxA) * (H - 8);
        y -= h;
        bars += `<rect x="${(i * bw + gap / 2).toFixed(2)}" y="${y.toFixed(2)}" width="${Math.max(0.5, bw - gap).toFixed(2)}" height="${h.toFixed(2)}" class="${cls}"/>`;
      }
      pts += `${(i * bw + bw / 2).toFixed(2)},${(H - (r.views / maxV) * (H - 8)).toFixed(2)} `;
    });
    const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
    const totals = { create: sum('create'), publish: sum('publish'), config: sum('config'), views: sum('views') };
    const summary = daySummary(totals);
    const hasViews = totals.views > 0;
    const tick = (i) => `<span style="left:${((i + 0.5) / n) * 100}%">${esc(fmtDay(days[i]))}</span>`;
    const ticks = n > 1 ? [0, Math.floor((n - 1) / 2), n - 1].map(tick).join('') : tick(0);
    const legend = [['create', 'dc-create'], ['publish', 'dc-publish'], ['config', 'dc-config'], ['views', 'dc-views']]
      .map(([k, cls]) => `<span class="dc-key"><i class="${cls}"></i>${esc(tp(`stats.n.${k}`, totals[k]))}</span>`).join('');
    const table = `<div class="sr-only"><table><thead><tr><th>${esc(t('stats.day'))}</th><th>${esc(t('stats.card.create'))}</th><th>${esc(t('stats.card.publish'))}</th><th>${esc(t('stats.card.config'))}</th><th>${esc(t('stats.card.views'))}</th></tr></thead><tbody>${rows.filter((r) => r.create + r.publish + r.config + r.views).map((r) => `<tr><td>${esc(fmtDay(r.day))}</td><td>${r.create}</td><td>${r.publish}</td><td>${r.config}</td><td>${r.views}</td></tr>`).join('')}</tbody></table></div>`;
    return `<div class="dc" role="img" aria-label="${esc(t('stats.dailyLabel', { summary }))}">
      <div class="dc-axis dc-axis-l" aria-hidden="true"><span>${fmtNum(maxA)}</span><span>0</span></div>
      <svg class="dc-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" y1="${H - 0.5}" x2="${W}" y2="${H - 0.5}" class="dc-base"/>${bars}
        ${hasViews ? `<polyline points="${pts.trim()}" class="dc-line" vector-effect="non-scaling-stroke"/>` : ''}
      </svg>
      ${hasViews ? `<div class="dc-axis dc-axis-r" aria-hidden="true"><span>${fmtNum(maxV)}</span><span>0</span></div>` : ''}
    </div><div class="dc-ticks" aria-hidden="true">${ticks}</div><div class="dc-legend">${legend}</div>${table}`;
  }

  function deltaHtml(cur, prev) {
    if (!prev && !cur) return '';
    if (cur === prev) return `<span class="stat-delta">${esc(t('stats.same'))}</span>`;
    const diff = cur - prev;
    const txt = prev ? `${diff > 0 ? '+' : ''}${Math.round((diff / prev) * 100)}%` : `+${fmtNum(diff)}`;
    return `<span class="stat-delta ${diff > 0 ? 'is-up' : 'is-down'}">${esc(t('stats.vsPrev', { delta: txt }))}</span>`;
  }
  function statsCards(s) {
    const p = s.totals.period, q = s.totals.previous;
    const card = (label, value, sub) => `<div class="stat-card"><span class="stat-label">${esc(label)}</span><span class="stat-value">${value}</span>${sub || ''}</div>`;
    const st = s.storage;
    const storageSub = st.quota !== null
      ? `<span class="stat-delta">${esc(t('stats.storage.left', { free: fmtBytes(st.available) }))}</span>`
      : `<span class="stat-delta">${esc(t('stats.storage.unlimited'))}</span>`;
    return [
      s.scope.kind === 'site' ? '' : card(t('stats.card.sites'), fmtNum(s.totals.sites), p.create ? `<span class="stat-delta is-up">+${esc(tp('stats.n.create', p.create))}</span>` : ''),
      card(t('stats.card.publish'), fmtNum(p.create + p.publish), deltaHtml(p.create + p.publish, q.create + q.publish)),
      card(t('stats.card.config'), fmtNum(p.config), deltaHtml(p.config, q.config)),
      card(t('stats.card.views'), fmtNum(p.views), `<span class="stat-delta">${esc(t('stats.viewsTotal', { count: fmtNum(s.totals.views_total) }))}</span>`),
      card(t('stats.card.storage'), esc(fmtBytes(st.used)), s.scope.kind === 'site' ? '' : st.server && st.server.limit
        ? `<span class="stat-delta${st.server.warn ? ' is-warn' : ''}">${esc(t('stats.storage.serverOf', { used: fmtBytes(st.server.used), limit: fmtBytes(st.server.limit) }))}</span>`
        : storageSub),
    ].join('');
  }

  function meter(parts, total, label) {
    const segs = parts.filter((x) => x.v > 0).map((x) => `<span class="sm-seg ${x.cls}" style="width:${Math.max(0.6, (x.v / total) * 100).toFixed(2)}%" title="${esc(`${x.label}: ${fmtBytes(x.v)}`)}"></span>`).join('');
    return `<div class="sm-bar" role="img" aria-label="${esc(label)}">${segs}</div>`;
  }
  function storagePanel(s) {
    const st = s.storage;
    const total = st.quota || Math.max(1, st.used);
    const headline = st.quota !== null ? t('stats.storage.of', { used: fmtBytes(st.used), quota: fmtBytes(st.quota) }) : fmtBytes(st.used);
    const key = (cls, label, v) => `<li><i class="${cls}"></i><span>${esc(label)}</span><span class="mono">${esc(fmtBytes(v))}</span></li>`;
    let html = `<p class="sm-head"><strong>${esc(headline)}</strong><span class="muted">${esc(st.quota !== null ? t('stats.storage.left', { free: fmtBytes(st.available) }) : t('stats.storage.unlimited'))}</span></p>
      ${meter([{ v: st.live, cls: 'sm-live', label: t('stats.storage.live') }, { v: st.versions, cls: 'sm-ver', label: t('stats.storage.versions') }], total, headline)}
      <ul class="sm-keys">${key('sm-live', t('stats.storage.live'), st.live)}${key('sm-ver', t('stats.storage.versions'), st.versions)}${st.quota !== null ? key('sm-free', t('stats.storage.available'), st.available) : ''}${key('sm-trash', t('stats.storage.trash'), st.trash)}</ul>`;
    if (st.spaces && st.spaces.length > 1) {
      const max = Math.max(1, ...st.spaces.map((x) => x.quota || x.used));
      html += `<h3 class="sm-sub">${esc(t('stats.storage.spaces'))}</h3><ul class="sm-spaces">${st.spaces.map((x) => {
        const name = x.slug ? x.name : t('ws.personal');
        const ic = x.slug ? wsIconHtml(x, 20) : avatarHtml(readData().user || {}, 20);
        const cap = x.quota || max;
        return `<li><span class="sm-space-name">${ic}<span class="ellipsis">${esc(name)}</span></span><span class="sm-mini"><span style="width:${Math.min(100, (x.used / cap) * 100).toFixed(1)}%"></span></span><span class="mono small">${esc(x.quota ? t('stats.storage.of', { used: fmtBytes(x.used), quota: fmtBytes(x.quota) }) : fmtBytes(x.used))}</span></li>`;
      }).join('')}</ul>`;
    }
    if (st.server) html += `<h3 class="sm-sub">${esc(t('stats.storage.server'))}</h3>${serverStorageHtml({ ...st.server, disk: null })}`;
    if (st.disk) {
      const mirage = st.used + st.trash;
      const other = Math.max(0, st.disk.total - st.disk.free - mirage);
      html += `<h3 class="sm-sub">${esc(t('stats.storage.disk'))}</h3><p class="muted small">${esc(t('stats.storage.diskLine', { free: fmtBytes(st.disk.free), total: fmtBytes(st.disk.total) }))}</p>
        ${meter([{ v: mirage, cls: 'sm-live', label: t('stats.storage.diskMirage') }, { v: other, cls: 'sm-other', label: t('stats.storage.diskOther') }], st.disk.total, t('stats.storage.diskLine', { free: fmtBytes(st.disk.free), total: fmtBytes(st.disk.total) }))}
        <ul class="sm-keys">${key('sm-live', t('stats.storage.diskMirage'), mirage)}${key('sm-other', t('stats.storage.diskOther'), other)}${key('sm-free', t('stats.storage.diskFree'), st.disk.free)}</ul>`;
    }
    return html;
  }

  function topTable(s, onSite) {
    if (!s.top.length) return `<p class="muted">${esc(t('stats.top.empty'))}</p>`;
    const th = (k, cls = '') => `<th scope="col"${cls ? ` class="${cls}"` : ''}>${esc(t(`stats.top.${k}`))}</th>`;
    return `<div class="table-wrap"><table class="table stats-top"><thead><tr>${th('site')}${th('views', 'num')}${th('publishes', 'num col-hide-sm')}${th('changes', 'num col-hide-sm')}${th('size', 'num col-hide-sm')}${th('last', 'col-hide-sm')}</tr></thead><tbody>${s.top.map((r) => `<tr>
      <td class="min0"><button type="button" class="link-btn ellipsis" data-site="${esc(r.slug)}">${esc(r.title || r.slug)}</button><span class="mono small subtle ellipsis">${esc(r.slug)}</span></td>
      <td class="num">${fmtNum(r.views)}</td><td class="num col-hide-sm">${fmtNum(r.publishes)}</td><td class="num col-hide-sm">${fmtNum(r.changes)}</td>
      <td class="num col-hide-sm mono small">${esc(fmtBytes(r.size))}</td><td class="col-hide-sm small subtle">${esc(r.last_at ? relTime(r.last_at) : '—')}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function eventText(e) {
    const actor = e.actor ? (e.actor.name || e.actor.email) : t('stats.system');
    const m = e.meta || {};
    const p = { actor, site: e.site, from: m.from || e.site, to: m.to || e.site, n: m.n || '' };
    // Se escapa la frase y luego se resaltan los nombres (ya escapados)
    let s = esc(t(`stats.ev.${e.type}`, Object.fromEntries(Object.keys(p).map((k) => [k, `\u0001${k}\u0002`]))));
    s = s.replace(/\u0001(\w+)\u0002/g, (_, k) => (k === 'actor' || k === 'n' ? esc(p[k]) : `<strong class="mono">${esc(p[k])}</strong>`));
    return s;
  }
  function recentList(s) {
    if (!s.recent.length) return `<p class="muted">${esc(t('stats.recent.empty'))}</p>`;
    return `<ul class="feed">${s.recent.map((e, i) => `<li class="feed-item"${i >= 10 ? ' hidden' : ''}>
      <span class="feed-av">${e.actor ? avatarHtml(e.actor, 24) : `<span class="feed-sys">${icon('clock')}</span>`}</span>
      <span class="feed-text">${eventText(e)}</span>
      <time class="feed-time small subtle" datetime="${esc(e.at)}" title="${esc(fullDate(e.at))}">${esc(relTime(e.at))}</time></li>`).join('')}</ul>${s.recent.length > 10 ? `<button type="button" class="btn btn-sm feed-more">${esc(t('stats.showMore'))}</button>` : ''}`;
  }

  function wireMetric(group, onChange) {
    if (!group) return;
    group.addEventListener('click', (e) => {
      const b = e.target.closest('[data-metric]');
      if (!b) return;
      $$('[data-metric]', group).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      onChange(b.dataset.metric);
    });
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.feed-more');
    if (!b) return;
    $$('.feed-item[hidden]', b.parentElement).forEach((li) => { li.hidden = false; });
    b.remove();
  });
  const scrollHeatToEnd = (root) => { const sc = $('.hm-scroll', root); if (sc) sc.scrollLeft = sc.scrollWidth; };

  function initStats() {
    const D = readData();
    const state = { workspace: D.workspace || 'all', days: D.days || 30, site: new URLSearchParams(location.search).get('site') || '', metric: 'all', data: null };
    const els = { cards: $('#stats-cards'), heat: $('#stats-heatmap'), daily: $('#stats-daily'), storage: $('#stats-storage'), top: $('#stats-top'), recent: $('#stats-recent') };
    const busy = (v) => Object.values(els).forEach((el) => el && el.setAttribute('aria-busy', String(v)));
    const syncUrl = () => {
      const p = new URLSearchParams();
      if (state.site) p.set('site', state.site);
      else if (state.workspace !== 'all') p.set('workspace', state.workspace);
      if (state.days !== 30) p.set('days', String(state.days));
      history.replaceState(null, '', `/stats${p.toString() ? `?${p}` : ''}`);
    };
    const renderHeat = () => { if (state.data) { els.heat.innerHTML = heatmapSvg(state.data.daily, state.metric); scrollHeatToEnd(els.heat); } };
    function siteChip() {
      let chip = $('#stats-site-chip');
      if (!state.site) { if (chip) chip.remove(); return; }
      if (!chip) {
        chip = document.createElement('div');
        chip.id = 'stats-site-chip';
        chip.className = 'stats-chip';
        els.cards.before(chip);
      }
      chip.innerHTML = `<span>${icon('globe')}<strong class="mono">${esc(state.site)}</strong></span><a class="btn btn-sm" href="/s/${state.site.split('/').map(encodeURIComponent).join('/')}/" target="_blank" rel="noopener">${icon('open')}<span>${esc(t('open'))}</span></a><button type="button" class="btn btn-ghost btn-icon btn-sm" id="stats-site-clear" aria-label="${esc(t('dlg.close'))}">${icon('x')}</button>`;
      $('#stats-site-clear', chip).addEventListener('click', () => { state.site = ''; load(); });
    }
    async function load() {
      syncUrl();
      siteChip();
      busy(true);
      try {
        const s = await api('GET', statsQuery(state));
        state.data = s;
        const fromKey = dayKey(new Date(s.from));
        els.cards.innerHTML = statsCards(s);
        renderHeat();
        els.daily.innerHTML = dailyChart(s.daily, fromKey);
        els.storage.innerHTML = s.scope.kind === 'site'
          ? (s.versions && s.versions.length
            ? `<p class="sm-head"><strong>${esc(fmtBytes(s.storage.used))}</strong></p><h3 class="sm-sub">${esc(t('stats.site.versions'))}</h3><ul class="sm-keys">${s.versions.map((v) => `<li><i class="sm-ver"></i><span>v${v.n} · ${esc(relTime(v.created_at))}</span><span class="mono">${esc(fmtBytes(v.size))}</span></li>`).join('')}</ul>`
            : `${storagePanel(s)}<p class="muted small">${esc(t('stats.site.noVersions'))}</p>`)
          : storagePanel(s);
        $('#stats-top').closest('.stats-panel').hidden = s.scope.kind === 'site';
        els.top.innerHTML = topTable(s);
        els.recent.innerHTML = recentList(s);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        busy(false);
      }
    }
    const sel = $('#stats-space');
    if (sel) sel.addEventListener('change', () => { state.workspace = sel.value; state.site = ''; load(); });
    const daysEl = $('#stats-days');
    if (daysEl) daysEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-days]');
      if (!b) return;
      $$('[data-days]', daysEl).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      state.days = Number(b.dataset.days);
      load();
    });
    wireMetric($('#stats-metric'), (m) => { state.metric = m; renderHeat(); });
    els.top.addEventListener('click', (e) => {
      const b = e.target.closest('[data-site]');
      if (!b) return;
      state.site = b.dataset.site;
      load();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    load();
  }

  /** Pestaña Estadísticas del panel de un sitio: tarjetas, mapa de 26 semanas, gráfica de 90 días y actividad. */
  async function renderSiteStats(root, slug) {
    root.setAttribute('aria-busy', 'true');
    try {
      const s = await api('GET', statsQuery({ site: slug, days: 90 }));
      const fromKey = dayKey(new Date(s.from));
      root.innerHTML = `<div class="stat-cards stat-cards-sm">${statsCards(s)}</div>
        <section class="stats-block"><h3 class="sm-sub">${esc(t('stats.daily'))}</h3>${dailyChart(s.daily, fromKey)}</section>
        <section class="stats-block"><h3 class="sm-sub">${esc(t('stats.activity'))}</h3>${heatmapSvg(s.daily, 'all', 26)}</section>
        <section class="stats-block"><h3 class="sm-sub">${esc(t('stats.site.versions'))}</h3>${s.versions && s.versions.length ? `<ul class="sm-keys">${s.versions.map((v) => `<li><i class="sm-ver"></i><span>v${v.n} · ${esc(relTime(v.created_at))}</span><span class="mono">${esc(fmtBytes(v.size))}</span></li>`).join('')}</ul>` : `<p class="muted small">${esc(t('stats.site.noVersions'))}</p>`}</section>
        <section class="stats-block">${recentList(s)}</section>
        <p><a class="btn btn-sm" href="/stats?site=${encodeURIComponent(slug)}">${icon('chart')}<span>${esc(t('stats.openStats'))}</span></a></p>`;
      scrollHeatToEnd(root);
    } catch (err) {
      root.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    } finally {
      root.setAttribute('aria-busy', 'false');
    }
  }

  // ---------- arranque ----------
  function start() {
    const page = document.body.dataset.page;
    try {
      initShell();
      if (page !== 'login') refreshUsage();
      if (page === 'login') initLogin();
      if (page === 'dashboard') initDashboard();
      else if (page === 'settings') initSettings();
      else if (page === 'admin') initAdmin();
      else if (page === 'stats') initStats();
    } catch (err) {
      console.error(err);
      toast(t('err.init', { error: err && err.message ? err.message : err }), 'error');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
