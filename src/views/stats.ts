// Página /stats: el esqueleto (filtros y secciones). app.js (initStats) pide /api/stats y dibuja tarjetas,
// heatmap, gráfica diaria, almacenamiento, sitios más activos y actividad reciente.
import type { User, Workspace } from '../types.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { esc, layout } from './html.ts';
import { pageHead } from './parts.ts';

const DAYS = [30, 90, 365];
const METRICS = ['all', 'publish', 'config', 'views'] as const;

export function statsPage(opts: { user: User; workspaces: Workspace[]; workspace: string; days: number; locale: Locale }): string {
  const { locale, workspaces } = opts;
  const T = (k: string) => esc(t(locale, k));
  const days = DAYS.includes(opts.days) ? opts.days : 30;
  const known = opts.workspace === 'all' || opts.workspace === 'personal' || workspaces.some((w) => w.slug === opts.workspace);
  const ws = known ? opts.workspace : 'all';
  const opt = (v: string, label: string) => `<option value="${esc(v)}"${v === ws ? ' selected' : ''}>${esc(label)}</option>`;
  const spaceSelect = `<label class="stats-filter"><span class="sr-only">${T('stats.space')}</span>
    <select id="stats-space">
      ${opt('all', t(locale, opts.user.role === 'admin' ? 'stats.allServer' : 'stats.allMine'))}
      ${opt('personal', t(locale, 'ui.ws.personal'))}
      ${workspaces.length ? `<optgroup label="${T('nav.spaces')}">${workspaces.map((w) => opt(w.slug, w.name)).join('')}</optgroup>` : ''}
    </select></label>`;
  const period = `<div class="segmented" role="group" aria-label="${T('stats.period')}" id="stats-days">
    ${DAYS.map((d) => `<button type="button" class="seg-btn" data-days="${d}" aria-pressed="${d === days}">${T(`stats.days.${d}`)}</button>`).join('')}
  </div>`;
  const metric = `<div class="segmented" role="group" aria-label="${T('stats.metric')}" id="stats-metric">
    ${METRICS.map((m, i) => `<button type="button" class="seg-btn" data-metric="${m}" aria-pressed="${i === 0}">${T(`stats.metric.${m}`)}</button>`).join('')}
  </div>`;
  const section = (id: string, title: string, extra = '', cls = '') =>
    `<section class="panel stats-panel ${cls}" aria-labelledby="${id}-h"><div class="stats-panel-head"><h2 class="section-title" id="${id}-h">${title}</h2>${extra}</div><div id="${id}" class="stats-body" aria-busy="true"></div></section>`;

  const body = `${pageHead(t(locale, 'stats.title'), { sub: t(locale, 'stats.sub'), actions: `${spaceSelect}${period}` })}
<div class="stats" id="stats">
  <div class="stat-cards" id="stats-cards" aria-live="polite"></div>
  ${section('stats-heatmap', T('stats.activity'), metric, 'stats-wide')}
  <div class="stats-grid">
    ${section('stats-daily', T('stats.daily'))}
    ${section('stats-storage', T('stats.storage'))}
  </div>
  ${section('stats-top', T('stats.top'))}
  ${section('stats-recent', T('stats.recent'))}
</div>`;
  return layout(t(locale, 'stats.title'), body, {
    page: 'stats',
    workspaces,
    user: opts.user,
    locale,
    data: { user: opts.user, workspace: ws, days },
  });
}
