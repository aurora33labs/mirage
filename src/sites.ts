// Operaciones sobre sitios compartidas por la API HTTP y el MCP remoto.
// Lanzan DeployError(clave i18n, params?, status) en vez de construir respuestas.
import { readdir, stat, mkdir, rename } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import * as db from './db.ts';
import { PUBLIC_URL, hashPassword } from './auth.ts';
import {
  deploySite,
  removeSiteFiles,
  rollbackSite,
  DeployError,
  moveSiteToTrash,
  moveSiteFromTrash,
  removeTrashFiles,
  trashDir,
  contentDir,
  renameSiteFiles,
} from './deploy.ts';
import { EXPIRY_OPTIONS, DEFAULT_EXPIRY, isExpiry, MAX_VERSIONS, TRASH_DAYS, MAX_EXPIRY_SECONDS } from './config.ts';
import type { Expiry } from './config.ts';
import { SLUG_RE } from './serve.ts';
import { deploySlots } from './ratelimit.ts';
import { zipDirStream } from './zipstream.ts';
import type { User, Site, SiteRow, SiteVersion, TrashedSite } from './types.ts';
import { logEvent } from './stats.ts';
import { checkServerRoom } from './storage.ts';
import { parseNote, parseTagChange, applyTagChange } from './tags.ts';

export const siteUrl = (slug: string) => `${PUBLIC_URL}/s/${slug}/`;

// ---------- permisos ----------
// Personal: el dueño (y el admin). Workspace: según el rol del miembro (el admin siempre).
//   view   → lector, editor, dueño: ver lista, versiones, archivos, descargar
//   edit   → editor, dueño: publicar, ajustes, rollback, renombrar
//   delete → dueño: borrar, papelera, mover a otro espacio
export type Access = 'view' | 'edit' | 'delete';
const RANK: Record<db.WorkspaceRole, number> = { viewer: 1, editor: 2, owner: 3 };
const NEED: Record<Access, number> = { view: 1, edit: 2, delete: 3 };

export function siteAccess(u: User, site: { owner_id: number; workspace_id?: number | null }, level: Access = 'edit'): boolean {
  if (u.role === 'admin') return true;
  if (!site.workspace_id) return site.owner_id === u.id;
  const r = db.workspaceRole(site.workspace_id, u.id);
  return !!r && RANK[r] >= NEED[level];
}
/** ¿Puede `u` publicar/editar en el workspace `wsId`? */
export const canEditWorkspace = (u: User, wsId: number) => siteAccess(u, { owner_id: 0, workspace_id: wsId }, 'edit');
export const canManage = (u: User, site: { owner_id: number; workspace_id?: number | null }) => siteAccess(u, site, 'edit');

export function visibleSites(u: User, workspace?: string): Site[] {
  const all = u.role === 'admin' ? db.listSites() : db.listSitesVisibleTo(u.id);
  if (workspace === undefined || workspace === '*') return all;
  if (workspace === '' || workspace === '~') return all.filter((s) => !s.workspace);
  return all.filter((s) => s.workspace?.slug === workspace);
}

/** Sitio que `user` puede ver; 404 si no lo ve, 403 si lo ve pero su rol no alcanza para `level`. */
function manageable(user: User, slug: string, level: Access = 'edit') {
  const site = db.getSiteRow(slug);
  if (!site || !siteAccess(user, site, 'view')) throw new DeployError('err.siteNotFound', 404);
  if (!siteAccess(user, site, level)) throw new DeployError('err.workspaceRole', 403);
  return site;
}

// ---------- referencias "ws/nombre" ----------
export const REF_RE = /^(?:([a-z0-9][a-z0-9-]{0,62})\/)?([a-z0-9][a-z0-9-]{0,62})$/;
/** Une un slug y un workspace opcional (`?workspace=`) en la referencia completa. */
export function siteRef(slug: string, workspace?: string | null): string {
  if (typeof slug !== 'string') throw new DeployError('err.invalidSlug');
  if (workspace === undefined || workspace === null || workspace === '' || workspace === '~') return slug;
  if (!SLUG_RE.test(workspace)) throw new DeployError('err.workspaceNotFound', 404);
  if (slug.startsWith(`${workspace}/`)) return slug;
  if (slug.includes('/')) throw new DeployError('err.invalidSlug');
  return `${workspace}/${slug}`;
}
/** Un nombre personal no puede coincidir con un workspace ni con el prefijo de uno renombrado. */
function assertPersonalSlugFree(name: string): void {
  if (db.getWorkspaceBySlug(name)) throw new DeployError('err.slugTaken', 409);
  if (db.redirectPrefixInUse(name)) throw new DeployError('err.slugReserved', { slug: name }, 409);
}
/** Workspace destino de una referencia que `user` puede ver (404 si no existe o no es miembro). */
function workspaceForRef(user: User, wsSlug: string): db.WorkspaceRow {
  const ws = db.getWorkspaceBySlug(wsSlug);
  if (!ws || (user.role !== 'admin' && !db.workspaceRole(ws.id, user.id))) throw new DeployError('err.workspaceNotFound', { workspace: wsSlug }, 404);
  return ws;
}
/** Un no admin que cambia el contenido de un sitio lo devuelve al sandbox (un sitio sin sandbox comparte origen
 *  con el panel: un editor de workspace no puede poner JS ahí aunque el sitio lo haya creado un admin). */
function resandbox(user: User, slug: string): void {
  if (user.role !== 'admin') db.updateSiteMeta(slug, { sandbox: true });
}

/** Expiración ya validada: una palabra clave (relativa a ahora) o una fecha ISO UTC normalizada. */
export type ExpiryInput = Expiry | string;

// Fecha ISO 8601: YYYY-MM-DD, o con hora (THH:MM[:SS[.sss]]) y zona opcional (Z o ±HH:MM; sin zona = UTC).
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/i;
const isoUtc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Valida una expiración: 'never'|'1h'|'1d'|'7d'|'30d' o una fecha ISO 8601 futura (≤ 1 año).
 *  Devuelve la palabra clave o la fecha normalizada (ISO UTC); undefined si no se envió. */
export function parseExpiry(v: unknown): ExpiryInput | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (isExpiry(v)) return v;
  const list = Object.keys(EXPIRY_OPTIONS).join(', ');
  if (typeof v !== 'string' || !ISO_RE.test(v.trim())) throw new DeployError('err.invalidExpires', { list });
  let s = v.trim().replace(' ', 'T');
  if (!s.includes('T')) s += 'T00:00:00Z';
  else if (!/(Z|[+-]\d{2}:\d{2})$/i.test(s)) s += 'Z';
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) throw new DeployError('err.invalidExpires', { list });
  if (ms <= Date.now()) throw new DeployError('err.expiresPast');
  if (ms > Date.now() + MAX_EXPIRY_SECONDS * 1000) throw new DeployError('err.expiresTooFar');
  return isoUtc(ms);
}

/** Fecha de expiración (ISO UTC) o null (nunca). */
export const expiryDate = (e: ExpiryInput): string | null => (isExpiry(e) ? db.isoIn(EXPIRY_OPTIONS[e]) : e);

/** tags se agregan a las que ya tenga el sitio; note la reemplaza. */
export type PublishOptions = { title?: string; expires?: ExpiryInput; tags?: unknown; note?: unknown };

const MB = 1024 * 1024;
const fmtMb = (bytes: number) => `${bytes >= 10 * MB ? Math.round(bytes / MB) : (bytes / MB).toFixed(1)} MB`;

/** Comprueba cuota y máximo de sitios del dueño antes de publicar `newSize` bytes.
 *  Al re-publicar, el contenido actual pasa a ser una versión (si MAX_VERSIONS > 0) y la más antigua
 *  se descarta si ya hay MAX_VERSIONS; sin versiones, el contenido actual se sustituye. */
function checkLimits(target: { workspace_id: number | null; owner_id: number }, existing: { id: number; size: number } | undefined, newSize: number): void {
  const u = usageFor(target);
  if (!existing && u.max_sites !== null && u.sites >= u.max_sites) throw new DeployError('err.maxSites', { max: u.max_sites }, 403);
  // Bytes netos que se suman: lo nuevo menos lo que se descarta (la versión más antigua, o el contenido actual sin versiones)
  let delta = newSize;
  if (existing) {
    if (MAX_VERSIONS > 0) {
      for (const v of db.listVersions(existing.id).slice(MAX_VERSIONS - 1)) delta -= v.size;
    } else delta -= existing.size;
  }
  // Lo que no aumenta el uso se permite aunque ya se esté por encima (p. ej. si el admin bajó la cuota)
  if (u.quota_bytes !== null && u.bytes + delta > u.quota_bytes && delta > 0)
    throw new DeployError('err.quotaExceeded', { used: fmtMb(u.bytes), limit: fmtMb(u.quota_bytes), size: fmtMb(newSize) }, 413);
  // Tope del servidor (Administración → Almacenamiento) y disco libre mínimo
  checkServerRoom(delta, newSize);
}

/** Uso del espacio donde vive (o vivirá) un sitio: el del workspace o el del dueño. */
const usageFor = (t: { workspace_id: number | null; owner_id: number }) => (t.workspace_id ? db.workspaceUsage(t.workspace_id) : db.userUsage(t.owner_id));

/** Comprueba que un sitio entero (`bytes`, con versiones) quepa en un espacio al llegar a él (mover, restaurar). */
function checkFits(target: { workspace_id: number | null; owner_id: number }, bytes: number): void {
  const u = usageFor(target);
  if (u.max_sites !== null && u.sites >= u.max_sites) throw new DeployError('err.maxSites', { max: u.max_sites }, 403);
  if (u.quota_bytes !== null && u.bytes + bytes > u.quota_bytes)
    throw new DeployError('err.quotaExceeded', { used: fmtMb(u.bytes), limit: fmtMb(u.quota_bytes), size: fmtMb(bytes) }, 413);
}

/** Crea o reemplaza el sitio con un mapa ya validado (buildFileMap / buildFileMapFromEntries). */
export async function publishSite(
  user: User,
  slug: string,
  files: Map<string, Uint8Array>,
  opts: PublishOptions = {},
): Promise<{ site: Site; url: string; created: boolean }> {
  const m = typeof slug === 'string' ? REF_RE.exec(slug) : null;
  if (!m) throw new DeployError('err.invalidSlug');
  const { title } = opts;
  const expires = parseExpiry(opts.expires);
  const tagChange = opts.tags === undefined ? undefined : parseTagChange({ add_tags: opts.tags });
  const note = opts.note === undefined ? undefined : parseNote(opts.note);
  const ws = m[1] ? workspaceForRef(user, m[1]) : undefined;
  const existing = db.getSiteRow(slug);
  if (existing) {
    if (!siteAccess(user, existing, 'edit'))
      throw siteAccess(user, existing, 'view') ? new DeployError('err.workspaceRole', 403) : new DeployError('err.slugOwnedByOther', 409);
  } else {
    if (ws && !canEditWorkspace(user, ws.id)) throw new DeployError('err.workspaceRole', 403);
    if (!ws) assertPersonalSlugFree(slug);
    claimSlug(user, slug);
  }
  let newSize = 0;
  for (const d of files.values()) newSize += d.byteLength;
  // La cuota es la del espacio del sitio: el workspace, o el dueño (un admin que re-publica el de otro gasta la de ese usuario)
  checkLimits(existing ?? { workspace_id: ws?.id ?? null, owner_id: user.id }, existing, newSize);

  let created = false;
  if (!existing) {
    try {
      db.createSite({
        slug,
        owner_id: user.id,
        workspace_id: ws?.id ?? null,
        title: title || m[2],
        size: 0,
        files: 0,
        expires_at: expiryDate(expires ?? DEFAULT_EXPIRY),
      });
      created = true;
    } catch {
      throw new DeployError('err.slugTaken', 409);
    }
  }
  try {
    await deploySlots.run(() => deploySite(slug, files, '', {
      keepVersion: !created,
      commit: (res) => {
        const newTitle = title || (created ? res.title || m[2] : undefined);
        db.updateSiteContent(slug, res.size, res.files, newTitle);
        if (!created) resandbox(user, slug);
        if (!created) {
          // Re-publicar: sin `expires` se conserva la actual (salvo que ya hubiera expirado → se aplica la de por defecto)
          if (expires) db.setSiteExpiry(slug, expiryDate(expires));
          else if (db.isExpired(existing!)) db.setSiteExpiry(slug, expiryDate(DEFAULT_EXPIRY));
        }
      },
    }));
  } catch (e) {
    if (created) db.deleteSiteRow(slug);
    throw e;
  }
  let row = db.getSiteRow(slug)!;
  if (tagChange) applyTagChange(row, db.toSite(row).tags.map((t) => t.name), tagChange);
  if (note !== undefined && note !== (row.note ?? null)) db.setSiteNote(row.id, note, user.id);
  if (tagChange || note !== undefined) row = db.getSiteRow(slug)!;
  logEvent(created ? 'create' : 'publish', row, user, { bytes: row.size });
  return { site: db.toSite(row), url: siteUrl(slug), created };
}

export function listSiteVersions(user: User, slug: string): SiteVersion[] {
  const site = manageable(user, slug, 'view');
  return db.listVersions(site.id);
}

export async function rollbackToVersion(user: User, slug: string, n: number): Promise<Site> {
  manageable(user, slug);
  if (!Number.isInteger(n) || n < 1) throw new DeployError('err.invalidVersion');
  await rollbackSite(slug, n);
  resandbox(user, slug);
  const row = db.getSiteRow(slug)!;
  logEvent('rollback', row, user, { bytes: row.size, meta: { n } });
  return db.toSite(row);
}

/** Manda sitios expirados a la papelera (o los borra si TRASH_DAYS = 0). Devuelve los slugs. */
export async function sweepExpired(): Promise<string[]> {
  const done: string[] = [];
  for (const slug of db.listExpiredSlugs()) {
    const row = db.getSiteRow(slug);
    if (!row || !db.isExpired(row)) continue; // re-publicado entre medias
    try {
      await trashSite(row, 'expired');
      done.push(slug);
    } catch (e) {
      console.error(`[expiración] no se pudo retirar ${slug}:`, e);
    }
  }
  if (done.length)
    console.log(`[expiración] ${TRASH_DAYS > 0 ? 'a la papelera' : 'borrados'} ${done.length} sitio(s): ${done.join(', ')}`);
  return done;
}

/** Un slug anterior (redirección) queda reservado para el dueño de ese sitio. Si lo usa él (o un admin)
 *  para un sitio nuevo, la redirección se libera; cualquier otro recibe 409. */
function claimSlug(user: User, slug: string): void {
  const r = db.redirectOwner(slug);
  if (!r) return;
  if (!siteAccess(user, r, 'edit')) throw new DeployError('err.slugReserved', { slug }, 409);
  db.deleteRedirect(slug);
}

/** Renombrar (`slug`), mover de espacio (`workspace`: slug o null = personal) y transferir (`owner_id`, solo admin,
 *  sitios personales). Se aplican después del resto de cambios; devuelve la referencia final. */
async function moveSite(user: User, site: SiteRow, b: Record<string, unknown>): Promise<string> {
  const curWs = site.workspace_id ? db.getWorkspace(site.workspace_id) : undefined;
  let target = curWs; // workspace destino (undefined = personal)
  let ownerId = site.owner_id;
  if (b.workspace !== undefined && (b.workspace ?? null) !== (curWs?.slug ?? null) && !(b.workspace === '' && !curWs)) {
    if (b.workspace !== null && b.workspace !== '' && typeof b.workspace !== 'string') throw new DeployError('err.invalidField', { field: 'workspace' });
    if (!siteAccess(user, site, 'delete')) throw new DeployError('err.workspaceRole', 403);
    target = b.workspace ? workspaceForRef(user, b.workspace as string) : undefined;
    if (target && !canEditWorkspace(user, target.id)) throw new DeployError('err.workspaceRole', 403);
    if (!target) ownerId = site.workspace_id ? user.id : site.owner_id; // de un workspace a lo personal de quien lo mueve
    checkFits({ workspace_id: target?.id ?? null, owner_id: ownerId }, db.siteBytes(site.id));
  }
  if (b.owner_id !== undefined && b.owner_id !== site.owner_id) {
    if (user.role !== 'admin') throw new DeployError('err.adminOnly', 403);
    if (target) throw new DeployError('err.invalidField', { field: 'owner_id' }); // en un workspace el dueño es el workspace
    const id = Number(b.owner_id);
    const u = Number.isInteger(id) ? db.getUser(id) : undefined;
    if (!u || u.disabled) throw new DeployError('err.userNotFound', 404);
    checkFits({ workspace_id: null, owner_id: id }, db.siteBytes(site.id));
    ownerId = id;
  }
  const curName = site.slug.slice(site.slug.indexOf('/') + 1);
  let name = curName;
  if (b.slug !== undefined && b.slug !== site.slug && b.slug !== curName) {
    let v = b.slug;
    if (typeof v === 'string' && target && v.startsWith(`${target.slug}/`)) v = v.slice(target.slug.length + 1);
    if (typeof v !== 'string' || !SLUG_RE.test(v)) throw new DeployError('err.invalidSlug');
    name = v;
  }
  const next = target ? `${target.slug}/${name}` : name;
  const wsChanged = (target?.id ?? null) !== (site.workspace_id ?? null);
  if (next !== site.slug) {
    if (db.getSiteRow(next)) throw new DeployError('err.slugTaken', 409);
    if (!target) assertPersonalSlugFree(next);
    const r = db.redirectOwner(next);
    if (r && r.site_id !== site.id) {
      if (!siteAccess(user, r, 'edit')) throw new DeployError('err.slugReserved', { slug: next }, 409);
      db.deleteRedirect(next);
    }
    await renameSiteFiles(site.slug, next, () => {
      db.renameSiteRow(site.id, site.slug, next, wsChanged ? (target?.id ?? null) : undefined);
      if (ownerId !== site.owner_id) db.setSiteOwner(site.id, ownerId);
    });
  } else if (ownerId !== site.owner_id) db.setSiteOwner(site.id, ownerId); // el sandbox efectivo se recalcula con el rol del nuevo dueño
  return next;
}

/** Libera un slug anterior de este sitio (deja de redirigir y queda disponible). */
export function releaseRedirect(user: User, slug: string, old: string): Site {
  const site = manageable(user, slug);
  const r = db.redirectOwner(old);
  if (!r || r.site_id !== site.id) throw new DeployError('err.notFound', 404);
  db.deleteRedirect(old);
  return db.toSite(db.getSiteRow(slug)!);
}

export async function updateSite(user: User, slug: string, b: Record<string, unknown>): Promise<Site> {
  const site = manageable(user, slug);
  const f: { title?: string; visibility?: 'public' | 'password'; pass_hash?: string | null; sandbox?: boolean } = {};

  if (b.title !== undefined) {
    if (typeof b.title !== 'string') throw new DeployError('err.invalidField', { field: 'title' });
    f.title = b.title.trim().slice(0, 200) || slug;
  }
  if (b.sandbox !== undefined) {
    if (typeof b.sandbox !== 'boolean') throw new DeployError('err.invalidField', { field: 'sandbox' });
    if (b.sandbox !== db.effectiveSandbox(site)) {
      if (user.role !== 'admin') throw new DeployError('err.sandboxAdminOnly', 403);
      if (!b.sandbox && site.owner_role !== 'admin') throw new DeployError('err.sandboxOwnerNotAdmin', 403);
      f.sandbox = b.sandbox;
    }
  }
  if (b.password !== undefined && b.password !== null && b.password !== '') {
    if (typeof b.password !== 'string' || b.password.length > 200) throw new DeployError('err.invalidField', { field: 'password' });
    f.pass_hash = await hashPassword(b.password);
  }
  if (b.visibility !== undefined) {
    if (b.visibility !== 'public' && b.visibility !== 'password') throw new DeployError('err.invalidField', { field: 'visibility' });
    f.visibility = b.visibility;
  }
  const expires = parseExpiry(b.expires);
  const note = b.note === undefined ? undefined : parseNote(b.note);
  const tagChange = parseTagChange(b);
  const finalVis = f.visibility ?? site.visibility;
  const finalHash = f.pass_hash !== undefined ? f.pass_hash : site.pass_hash;
  if (finalVis === 'password' && !finalHash) throw new DeployError('err.passwordRequired');

  db.updateSiteMeta(slug, f);
  if (expires) db.setSiteExpiry(slug, expiryDate(expires));
  const noteChanged = note !== undefined && note !== (site.note ?? null);
  if (noteChanged) db.setSiteNote(site.id, note, user.id);
  const tagsChanged = !!tagChange && applyTagChange(site, db.toSite(site).tags.map((t) => t.name), tagChange);
  const finalSlug = await moveSite(user, site, b);
  const row = db.getSiteRow(finalSlug)!;
  // Solo lo que cambió de verdad (el formulario del panel manda todos los campos)
  const changed: string[] = [];
  if (f.title !== undefined && f.title !== site.title) changed.push('title');
  if (f.visibility !== undefined && f.visibility !== site.visibility) changed.push('visibility');
  else if (f.pass_hash !== undefined) changed.push('password');
  if (f.sandbox !== undefined) changed.push('sandbox');
  if (expires) changed.push('expires');
  if (noteChanged) changed.push('note');
  if (tagsChanged) changed.push('tags');
  if (row.owner_id !== site.owner_id && (row.workspace_id ?? null) === (site.workspace_id ?? null)) changed.push('owner');
  if (changed.length) logEvent('settings', row, user, { meta: { fields: changed } });
  if (finalSlug !== slug)
    logEvent((row.workspace_id ?? null) !== (site.workspace_id ?? null) ? 'move' : 'rename', row, user, { meta: { from: slug, to: finalSlug } });
  return db.toSite(row);
}

/** Borra un sitio: va a la papelera durante TRASH_DAYS días (o se elimina ya si TRASH_DAYS = 0).
 *  Devuelve `trashDays` (0 = borrado definitivo) para que el llamador lo cuente. */
export async function deleteSite(user: User, slug: string): Promise<{ trashDays: number }> {
  const row = manageable(user, slug, 'delete');
  await trashSite(row, user.role === 'admin' && row.owner_id !== user.id && !row.workspace_id ? 'admin' : 'user', undefined, user);
  return { trashDays: TRASH_DAYS };
}

// ---------- papelera ----------

/** Retira un sitio vivo: a la papelera (archivos a trash/<id>, slug liberado) o, con TRASH_DAYS = 0, borrado. */
export async function trashSite(row: { id: number; slug: string }, reason: 'user' | 'expired' | 'admin', newOwner?: number, actor?: User): Promise<void> {
  logEvent(reason === 'expired' ? 'expire' : 'delete', db.getSiteRow(row.slug), actor ?? null);
  if (TRASH_DAYS <= 0) {
    db.deleteSiteRow(row.slug);
    await removeSiteFiles(row.slug);
    return;
  }
  await moveSiteToTrash(row.slug, row.id, () => db.trashSiteRow(row.id, reason, newOwner));
}

/** Manda a la papelera todos los sitios de un usuario y pasa su propiedad a `adminId`
 *  (así el ON DELETE CASCADE de users no se los lleva y siguen siendo restaurables). */
export async function trashUserSites(userId: number, adminId: number): Promise<number> {
  let n = 0;
  for (const slug of db.listSiteSlugsByOwner(userId)) {
    const row = db.getSiteRow(slug);
    if (!row) continue;
    await trashSite(row, 'admin', adminId);
    n++;
  }
  db.reassignWorkspaceSites(userId, adminId); // los que creó en workspaces se quedan allí
  db.reassignTrash(userId, adminId); // lo que ya estaba en su papelera
  return n;
}

const purgeAt = (deletedAt: string) => isoUtc(Date.parse(deletedAt) + TRASH_DAYS * 86400_000);

function toTrashed(r: db.TrashRow): TrashedSite {
  return {
    id: r.id,
    slug: r.deleted_slug,
    title: r.title,
    owner_id: r.owner_id,
    owner_email: r.owner_email,
    workspace: r.workspace_slug ?? null,
    size: r.size,
    files: r.files,
    versions: r.versions ?? 0,
    expires_at: r.expires_at,
    deleted_at: r.deleted_at,
    deleted_reason: r.deleted_reason,
    purge_at: purgeAt(r.deleted_at),
  };
}

/** Papelera visible: la propia (admin: toda). */
export function listTrashFor(user: User): TrashedSite[] {
  return (user.role === 'admin' ? db.listTrash() : db.listTrash(user.id)).map(toTrashed);
}

function trashedManageable(user: User, id: number): db.TrashRow {
  const row = Number.isInteger(id) ? db.getTrashRow(id) : undefined;
  if (!row || !siteAccess(user, row, 'delete')) throw new DeployError('err.trashNotFound', 404);
  return row;
}

/** Restaura un sitio de la papelera. `slug` opcional (si el original ya está ocupado). Si se retiró por
 *  expiración, la nueva expiración es la por defecto (desde ahora) salvo que se pase `expires`. */
export async function restoreFromTrash(user: User, id: number, b: Record<string, unknown>): Promise<Site> {
  const row = trashedManageable(user, id);
  // Vuelve a su workspace (con su slug actual, por si se renombró); si el workspace ya no existe, a lo personal.
  const wsSlug = row.workspace_id ? row.workspace_slug : null;
  let name = row.deleted_slug.slice(row.deleted_slug.indexOf('/') + 1);
  if (b.slug !== undefined && b.slug !== null && b.slug !== '') {
    let v = b.slug;
    if (typeof v === 'string' && wsSlug && v.startsWith(`${wsSlug}/`)) v = v.slice(wsSlug.length + 1);
    if (typeof v !== 'string' || !SLUG_RE.test(v)) throw new DeployError('err.invalidSlug');
    name = v;
  }
  const slug = wsSlug ? `${wsSlug}/${name}` : name;
  if (db.slugInUse(slug)) throw new DeployError('err.slugTaken', { slug: name }, 409);
  if (!wsSlug) {
    try {
      assertPersonalSlugFree(slug);
    } catch (e) {
      if (e instanceof DeployError && e.message === 'err.slugTaken') throw new DeployError('err.slugTaken', { slug: name }, 409);
      throw e;
    }
  }
  const red = db.redirectOwner(slug);
  if (red && red.site_id === row.id) db.deleteRedirect(slug);
  else if (red) claimSlug(user, slug);
  const expires = parseExpiry(b.expires);
  let expiresAt: string | null;
  if (expires) expiresAt = expiryDate(expires);
  else if (row.deleted_reason === 'expired' || db.isExpired(row)) expiresAt = expiryDate(DEFAULT_EXPIRY);
  else expiresAt = row.expires_at;
  // Al restaurar vuelve a contar: se aplican los límites de su espacio
  checkFits({ workspace_id: wsSlug ? row.workspace_id : null, owner_id: row.owner_id }, row.size + db.listVersions(row.id).reduce((a, v) => a + v.size, 0));
  try {
    await moveSiteFromTrash(row.id, slug, () => {
      if (db.slugInUse(slug)) throw new DeployError('err.slugTaken', { slug }, 409); // carrera con un deploy
      db.restoreSiteRow(row.id, slug, expiresAt, wsSlug ? row.workspace_id : null);
    });
  } catch (e) {
    if (db.getSiteRow(slug)?.id === row.id) db.reTrashRow(row);
    throw e;
  }
  const restored = db.getSiteRow(slug)!;
  logEvent('restore', restored, user);
  return db.toSite(restored);
}

/** Borra definitivamente un sitio de la papelera (fila, versiones y archivos). */
export async function purgeFromTrash(user: User, id: number): Promise<void> {
  const row = trashedManageable(user, id);
  logEvent('purge', row, user, { slug: row.deleted_slug });
  db.deleteSiteById(row.id);
  await removeTrashFiles(row.id);
}

/** Purga lo que lleva más de TRASH_DAYS en la papelera. */
export async function sweepTrash(): Promise<number> {
  const cutoff = isoUtc(Date.now() - TRASH_DAYS * 86400_000);
  let n = 0;
  for (const id of db.listTrashBefore(cutoff)) {
    try {
      const row = db.getTrashRow(id);
      if (row) logEvent('purge', row, null, { slug: row.deleted_slug });
      db.deleteSiteById(id);
      await removeTrashFiles(id);
      n++;
    } catch (e) {
      console.error(`[papelera] no se pudo purgar ${id}:`, e);
    }
  }
  if (n) console.log(`[papelera] purgados ${n} sitio(s) con más de ${TRASH_DAYS} día(s)`);
  return n;
}

/** Al arrancar: carpetas de sites/ (y versions/) sin un sitio vivo se mueven a la papelera, nunca se borran.
 *  Si hay una fila en la papelera con ese slug original y sin archivos, vuelven a ella; si no, a trash/orphans/. */
export async function adoptOrphans(): Promise<void> {
  const live = db.liveSlugs();
  const stamp = Date.now();
  for (const [base, kind] of [
    [db.SITES_DIR, 'current'],
    [db.VERSIONS_DIR, 'versions'],
  ] as const) {
    let names: string[];
    try {
      names = (await readdir(base, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      continue;
    }
    // Carpetas de workspace (sites/<ws>/<nombre>): se revisa cada sitio dentro, no la carpeta del workspace
    const expanded: string[] = [];
    for (const name of names) {
      if (!db.getWorkspaceBySlug(name)) {
        expanded.push(name);
        continue;
      }
      try {
        for (const e of await readdir(join(base, name), { withFileTypes: true })) if (e.isDirectory()) expanded.push(`${name}/${e.name}`);
      } catch {}
    }
    for (const name of expanded) {
      if (live.has(name)) continue;
      const id = db.trashIdByOriginalSlug(name);
      let dest = id !== undefined ? join(trashDir(id), kind) : '';
      if (dest) {
        try {
          await stat(dest);
          dest = ''; // ya tiene archivos
        } catch {}
      }
      if (!dest) dest = join(db.TRASH_DIR, 'orphans', `${name.replace('/', '--')}-${stamp}`, kind);
      try {
        await mkdir(join(dest, '..'), { recursive: true });
        await rename(join(base, name), dest);
        console.warn(`[papelera] carpeta huérfana ${join(base, name)} → ${dest}`);
      } catch (e) {
        console.error(`[papelera] no se pudo mover la carpeta huérfana ${join(base, name)}:`, e);
      }
    }
  }
}

// ---------- descarga ----------

/** Zip (streaming) del contenido actual o de la versión `v`. */
export function siteArchive(user: User, slug: string, v?: number): { stream: ReadableStream<Uint8Array>; filename: string } {
  const site = manageable(user, slug, 'view');
  if (v !== undefined) {
    if (!Number.isInteger(v) || v < 1) throw new DeployError('err.invalidVersion');
    if (!db.getVersion(site.id, v)) throw new DeployError('err.versionNotFound', 404);
  }
  const base = slug.replace('/', '-');
  return { stream: zipDirStream(contentDir(slug, v)), filename: v === undefined ? `${base}.zip` : `${base}-v${v}.zip` };
}

async function walk(dir: string, base: string, out: { path: string; size: number }[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, base, out);
    else if (e.isFile()) out.push({ path: relative(base, p).split(sep).join('/'), size: (await stat(p)).size });
  }
}

export async function listSiteFiles(user: User, slug: string): Promise<{ path: string; size: number }[]> {
  manageable(user, slug, 'view');
  const root = join(db.SITES_DIR, slug);
  const files: { path: string; size: number }[] = [];
  await walk(root, root, files);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
