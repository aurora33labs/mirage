// Estadísticas: actividad (eventos y vistas por día), almacenamiento y sitios más activos de un alcance
// (todo lo que ve el usuario, Personal, un workspace o un sitio). Lo usan la API HTTP, el MCP y la página /stats.
import * as db from './db.ts';
import { DeployError } from './deploy.ts';
import { siteAccess } from './sites.ts';
import { workspaceFor, listWorkspacesFor } from './workspaces.ts';
import { serverStorage } from './storage.ts';
import type { User } from './types.ts';

/** Registra una acción sobre un sitio. Nunca lanza: las estadísticas no pueden romper la acción principal. */
export function logEvent(
  type: db.EventType,
  site: { id: number; slug: string; workspace_id?: number | null; owner_id: number } | null | undefined,
  actor: User | null,
  extra: { bytes?: number | null; meta?: Record<string, unknown> | null; slug?: string } = {},
): void {
  if (!site) return;
  try {
    db.insertEvent({
      type,
      site_id: site.id,
      site_slug: extra.slug ?? site.slug,
      workspace_id: site.workspace_id ?? null,
      owner_id: site.owner_id,
      actor_id: actor?.id ?? null,
      bytes: extra.bytes ?? null,
      meta: extra.meta ?? null,
    });
  } catch (e) {
    console.error('[stats] no se pudo registrar el evento', type, e);
  }
}

export const STATS_DAYS = [30, 90, 365] as const;
const HEATMAP_DAYS = 371; // 53 semanas

export type StatsQuery = { workspace?: string; site?: string; days?: number; tz?: number };

type Space = { slug: string | null; name: string; icon: string | null; used: number; quota: number | null; sites: number };

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Resuelve y autoriza el alcance. workspace: undefined/'all' = todo lo visible, 'personal' = lo propio, o un slug. */
function resolveScope(user: User, q: StatsQuery): { scope: db.StatsScope; label: { kind: string; slug?: string; name?: string; icon?: string | null } } {
  if (q.site) {
    const row = db.getSiteRow(q.site);
    if (!row || !siteAccess(user, row, 'view')) throw new DeployError('err.siteNotFound', 404);
    return { scope: { kind: 'site', id: row.id }, label: { kind: 'site', slug: row.slug, name: row.title || row.slug } };
  }
  const w = q.workspace;
  if (w === 'personal' || w === '~') return { scope: { kind: 'personal', userId: user.id }, label: { kind: 'personal' } };
  if (w && w !== 'all' && w !== '*') {
    const ws = workspaceFor(user, w);
    return { scope: { kind: 'workspace', id: ws.id }, label: { kind: 'workspace', slug: ws.slug, name: ws.name || ws.slug, icon: ws.icon ?? null } };
  }
  if (user.role === 'admin') return { scope: { kind: 'server' }, label: { kind: 'all' } };
  return { scope: { kind: 'user', userId: user.id, wsIds: db.listUserWorkspaces(user.id).map((x) => x.id) }, label: { kind: 'all' } };
}

/** Espacios incluidos en el alcance con su uso y cuota (para el desglose de almacenamiento). */
function spacesFor(user: User, scope: db.StatsScope): Space[] {
  const personal = (id: number, name: string): Space => {
    const u = db.userUsage(id);
    return { slug: null, name, icon: null, used: u.bytes, quota: u.quota_bytes, sites: u.sites };
  };
  const wsSpace = (w: { id: number; slug: string; name: string; icon: string | null }): Space => {
    const u = db.workspaceUsage(w.id);
    return { slug: w.slug, name: w.name || w.slug, icon: w.icon, used: u.bytes, quota: u.quota_bytes, sites: u.sites };
  };
  if (scope.kind === 'personal') return [personal(user.id, '')];
  if (scope.kind === 'workspace') {
    const w = db.getWorkspace(scope.id)!;
    return [wsSpace({ id: w.id, slug: w.slug, name: w.name, icon: w.icon ?? null })];
  }
  if (scope.kind === 'user' || scope.kind === 'server') {
    // El admin (servidor) ve su Personal y todos los workspaces; el resto, los suyos
    return [personal(user.id, ''), ...listWorkspacesFor(user).map((w) => wsSpace(w))];
  }
  return [];
}

export async function getStats(user: User, q: StatsQuery = {}) {
  const days = (STATS_DAYS as readonly number[]).includes(Number(q.days)) ? Number(q.days) : 30;
  const tz = Number.isFinite(Number(q.tz)) ? Math.max(-840, Math.min(840, Math.trunc(Number(q.tz)))) : 0;
  const { scope, label } = resolveScope(user, q);

  // Días en la zona de quien mira: el periodo empieza a medianoche local de hace `days - 1` días
  const nowMs = Date.now();
  const localMidnight = (msAgoDays: number) => {
    const local = new Date(nowMs + tz * 60_000);
    local.setUTCHours(0, 0, 0, 0);
    return local.getTime() - msAgoDays * 86400_000 - tz * 60_000;
  };
  const from = iso(localMidnight(days - 1));
  const prevFrom = iso(localMidnight(2 * days - 1));
  const heatFrom = iso(localMidnight(HEATMAP_DAYS - 1));

  const daily = db.statsDaily(scope, heatFrom, tz);
  const storage = db.statsStorage(scope);
  // +1 h: las vistas van por hora; así entra la hora en curso
  const period = db.statsPeriodCounts(scope, from, iso(nowMs + 3600_000));
  const previous = db.statsPeriodCounts(scope, prevFrom, from);
  const spaces = spacesFor(user, scope);
  const quotaKnown = spaces.length > 0 && spaces.every((s) => s.quota !== null);
  const quota = quotaKnown ? spaces.reduce((a, s) => a + (s.quota ?? 0), 0) : null;
  const used = storage.live + storage.versions;

  const wsNames = new Map(db.listWorkspaces().map((w) => [w.id, { slug: w.slug, name: w.name || w.slug }]));
  return {
    scope: label,
    days,
    tz,
    from,
    storage: {
      used,
      live: storage.live,
      versions: storage.versions,
      trash: storage.trash,
      quota,
      available: quota === null ? null : Math.max(0, quota - used),
      spaces: scope.kind === 'site' ? [] : spaces,
      ...(user.role === 'admin' && scope.kind === 'server' ? serverFields() : {}),
    },
    totals: {
      sites: storage.sites,
      views_total: storage.views_total,
      period,
      previous,
    },
    daily,
    top: scope.kind === 'site' ? [] : db.statsTopSites(scope, from),
    recent: db.statsRecent(scope, 30).map((e) => ({
      at: e.at,
      type: e.type,
      site: e.site_slug,
      live: e.site_id !== null && !!db.getSiteRow(e.site_slug),
      workspace: e.workspace_id ? (wsNames.get(e.workspace_id)?.slug ?? null) : null,
      bytes: e.bytes,
      meta: e.meta ? safeJson(e.meta) : null,
      actor: e.actor_id ? { name: e.actor_name || '', email: e.actor_email || '', avatar: e.actor_avatar } : null,
    })),
    ...(scope.kind === 'site' ? { versions: db.listVersions(scope.id).map((v) => ({ n: v.n, size: v.size, created_at: v.created_at })) } : {}),
  };
}
export type Stats = Awaited<ReturnType<typeof getStats>>;

/** Para el admin con alcance «todo el servidor»: disco y tope de Mirage (Administración → Almacenamiento). */
function serverFields() {
  const st = serverStorage();
  return { disk: st.disk, server: { used: st.used, limit: st.limit, reserve: st.reserve, warn: st.warn, full: st.full } };
}

function safeJson(s: string): Record<string, unknown> | null {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
