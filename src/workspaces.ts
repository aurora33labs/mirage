// Workspaces: espacios compartidos con miembros (dueño / editor / lector). Solo el admin los crea y gestiona miembros.
// Sus sitios se publican en /s/<workspace>/<slug> (la fila del sitio guarda "<workspace>/<slug>" como slug).
// Lanzan DeployError(clave i18n, params?, status), igual que sites.ts; los usan la API HTTP y el MCP.
import * as db from './db.ts';
import { DeployError, renameWorkspaceFiles, removeWorkspaceDirs } from './deploy.ts';
import { SLUG_RE } from './serve.ts';
import { trashSite } from './sites.ts';
import { isWsIcon } from './views/wsicons.ts';
import type { User, Workspace, WorkspaceRole } from './types.ts';

export const ROLES: WorkspaceRole[] = ['owner', 'editor', 'viewer'];
const isRole = (v: unknown): v is WorkspaceRole => typeof v === 'string' && (ROLES as string[]).includes(v);

function adminOnly(user: User): void {
  if (user.role !== 'admin') throw new DeployError('err.adminOnly', 403);
}

/** Workspace que `user` puede ver (miembro o admin); 404 si no. */
export function workspaceFor(user: User, slug: string): db.WorkspaceRow {
  const ws = typeof slug === 'string' ? db.getWorkspaceBySlug(slug) : undefined;
  if (!ws || (user.role !== 'admin' && !db.workspaceRole(ws.id, user.id))) throw new DeployError('err.workspaceNotFound', { workspace: String(slug) }, 404);
  return ws;
}

function toWorkspace(w: db.WorkspaceRow, role: WorkspaceRole | null, counts: Map<number, { members: number; sites: number }>, admin: boolean): Workspace {
  const c = counts.get(w.id) ?? { members: 0, sites: 0 };
  return {
    id: w.id,
    slug: w.slug,
    name: w.name || w.slug,
    icon: w.icon ?? null,
    role,
    members: c.members,
    sites: c.sites,
    ...(admin ? { usage: db.workspaceUsage(w.id), limits: { quota_mb: w.quota_mb ?? null, max_sites: w.max_sites ?? null } } : {}),
    created_at: w.created_at,
  };
}

/** Los workspaces de `user` con su rol; el admin ve todos (con uso y límites). */
export function listWorkspacesFor(user: User): Workspace[] {
  const counts = db.workspaceCounts();
  const mine = new Map(db.listUserWorkspaces(user.id).map((w) => [w.id, w.role]));
  if (user.role === 'admin') return db.listWorkspaces().map((w) => toWorkspace(w, mine.get(w.id) ?? null, counts, true));
  return db.listUserWorkspaces(user.id).map((w) => toWorkspace(w, w.role, counts, false));
}

export function getWorkspaceView(user: User, slug: string): Workspace {
  const ws = workspaceFor(user, slug);
  return toWorkspace(ws, db.workspaceRole(ws.id, user.id), db.workspaceCounts(), user.role === 'admin');
}

function validSlug(v: unknown): string {
  if (typeof v !== 'string' || !SLUG_RE.test(v)) throw new DeployError('err.invalidWorkspaceSlug');
  // El primer segmento de /s/ es compartido con los sitios personales: no puede chocar con uno ni con una redirección
  if (db.topSegmentInUse(v)) throw new DeployError('err.workspaceSlugTaken', { slug: v }, 409);
  return v;
}
const validName = (v: unknown, fallback: string): string => {
  if (v !== undefined && typeof v !== 'string') throw new DeployError('err.invalidField', { field: 'name' });
  return ((v as string | undefined) ?? '').trim().slice(0, 100) || fallback;
};
/** "<figura>:<color>" del catálogo, o null (= el automático). */
const validIcon = (v: unknown): string | null => {
  if (v === null || v === '') return null;
  if (!isWsIcon(v)) throw new DeployError('err.invalidField', { field: 'icon' });
  return v;
};

export function createWorkspace(user: User, b: Record<string, unknown>): Workspace {
  adminOnly(user);
  const slug = validSlug(b.slug);
  const name = validName(b.name, slug);
  const icon = b.icon === undefined ? null : validIcon(b.icon);
  let ws: db.WorkspaceRow;
  try {
    ws = db.createWorkspace(slug, name, icon);
  } catch {
    throw new DeployError('err.workspaceSlugTaken', { slug }, 409); // carrera (UNIQUE)
  }
  return getWorkspaceView(user, ws.slug);
}

const LIMIT_MAX = 1_000_000_000;
/** name, icon, slug (renombrar: las URLs viejas redirigen), quota_mb / max_sites (null = los de la instancia; 0 = ilimitado). */
export async function updateWorkspace(user: User, slug: string, b: Record<string, unknown>): Promise<Workspace> {
  adminOnly(user);
  const ws = workspaceFor(user, slug);
  const f: { name?: string; icon?: string | null; quota_mb?: number | null; max_sites?: number | null } = {};
  if (b.name !== undefined) f.name = validName(b.name, ws.slug);
  if (b.icon !== undefined) f.icon = validIcon(b.icon);
  for (const k of ['quota_mb', 'max_sites'] as const) {
    if (b[k] === undefined) continue;
    const v = b[k];
    if (v !== null && (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > LIMIT_MAX)) throw new DeployError('err.invalidField', { field: k });
    f[k] = v as number | null;
  }
  let finalSlug = ws.slug;
  if (b.slug !== undefined && b.slug !== ws.slug) {
    const next = validSlug(b.slug);
    const sites = db.workspaceSiteRows(ws.id).map((s) => s.slug);
    await renameWorkspaceFiles(ws.slug, next, sites, () => db.renameWorkspaceRows(ws.id, ws.slug, next));
    finalSlug = next;
  }
  db.updateWorkspace(ws.id, f);
  return getWorkspaceView(user, finalSlug);
}

/** Borra el workspace: sus sitios van a la papelera del admin (restaurables como personales) y se quitan los miembros. */
export async function deleteWorkspace(user: User, slug: string): Promise<{ trashed: number }> {
  adminOnly(user);
  const ws = workspaceFor(user, slug);
  let trashed = 0;
  for (const row of db.workspaceSiteRows(ws.id)) {
    await trashSite(row, 'admin', user.id);
    trashed++;
  }
  db.db.prepare('UPDATE sites SET owner_id = ? WHERE workspace_id = ? AND deleted_at IS NOT NULL').run(user.id, ws.id);
  db.deleteRedirectPrefix(ws.slug);
  db.deleteWorkspaceRow(ws.id); // ON DELETE: miembros en cascada; sites.workspace_id → NULL
  await removeWorkspaceDirs(ws.slug);
  return { trashed };
}

export function listMembersFor(user: User, slug: string): db.WorkspaceMember[] {
  return db.listMembers(workspaceFor(user, slug).id);
}

/** Agrega (o cambia el rol de) un usuario existente, por email o user_id. */
export function setMemberFor(user: User, slug: string, b: Record<string, unknown>): db.WorkspaceMember[] {
  adminOnly(user);
  const ws = workspaceFor(user, slug);
  if (!isRole(b.role)) throw new DeployError('err.invalidField', { field: 'role' });
  let target: User | undefined;
  if (typeof b.email === 'string' && b.email.trim()) {
    const row = db.getUserRowByEmail(b.email.trim());
    target = row ? db.getUser(row.id) : undefined;
  } else if (b.user_id !== undefined) {
    const id = Number(b.user_id);
    target = Number.isInteger(id) ? db.getUser(id) : undefined;
  }
  if (!target) throw new DeployError('err.userNotFound', 404);
  db.setMember(ws.id, target.id, b.role);
  return db.listMembers(ws.id);
}

/** Quita a un miembro (por user_id o email). */
export function removeMemberFor(user: User, slug: string, who: { user_id?: number; email?: string }): db.WorkspaceMember[] {
  adminOnly(user);
  const ws = workspaceFor(user, slug);
  let id = who.user_id;
  if (id === undefined && who.email) id = db.getUserRowByEmail(who.email.trim())?.id;
  if (id === undefined || !Number.isInteger(id) || !db.removeMember(ws.id, id)) throw new DeployError('err.memberNotFound', 404);
  return db.listMembers(ws.id);
}
