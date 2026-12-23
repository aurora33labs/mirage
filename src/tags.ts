// Nota interna y etiquetas de un proyecto. Las etiquetas son libres y propias de cada espacio (un workspace o lo
// personal de un usuario): el sitio guarda solo el nombre y el color se guarda por espacio, así mover o transferir
// un sitio no exige reasignar nada. Nunca se muestran en /s/*.
import * as db from './db.ts';
import { DeployError } from './deploy.ts';
import { siteAccess } from './sites.ts';
import { workspaceFor } from './workspaces.ts';
import type { User, TagColor } from './types.ts';

export const NOTE_MAX = 1000;
export const TAG_MAX = 32;
export const MAX_TAGS = 10;

/** Nombre de etiqueta normalizado («#Cliente  X» → «Cliente X»); lanza err.invalidTag si no vale. */
export function normTag(v: unknown): string {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().replace(/^#+/, '').trim() : '';
  if (!s || [...s].length > TAG_MAX || /[,\u0000-\u001f]/.test(s)) throw new DeployError('err.invalidTag', { tag: String(v ?? '').slice(0, 40), max: TAG_MAX });
  return s;
}
/** Lista de etiquetas: array o texto separado por comas. Sin duplicados (sin distinguir mayúsculas). */
export function parseTagList(v: unknown, field = 'tags'): string[] {
  const raw = typeof v === 'string' ? v.split(',').filter((x) => x.trim()) : v;
  if (!Array.isArray(raw)) throw new DeployError('err.invalidField', { field });
  const out: string[] = [];
  for (const x of raw) {
    const n = normTag(x);
    if (!out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
  }
  return out;
}
/** Nota: texto o null; vacía = sin nota. */
export function parseNote(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== 'string') throw new DeployError('err.invalidField', { field: 'note' });
  const s = v.replace(/\r\n?/g, '\n').trim();
  if ([...s].length > NOTE_MAX) throw new DeployError('err.noteTooLong', { max: NOTE_MAX });
  return s || null;
}

export type TagChange = { tags?: unknown; add_tags?: unknown; remove_tags?: unknown };
/** Valida un cambio de etiquetas sin aplicarlo. undefined = no hay cambio pedido. */
export function parseTagChange(b: TagChange): { set?: string[]; add: string[]; remove: string[] } | undefined {
  if (b.tags === undefined && b.add_tags === undefined && b.remove_tags === undefined) return undefined;
  return {
    set: b.tags === undefined || b.tags === null ? (b.tags === null ? [] : undefined) : parseTagList(b.tags, 'tags'),
    add: b.add_tags === undefined ? [] : parseTagList(b.add_tags, 'add_tags'),
    remove: b.remove_tags === undefined ? [] : parseTagList(b.remove_tags, 'remove_tags'),
  };
}

/** Aplica un cambio ya validado a un sitio. Conserva cómo se escribe una etiqueta que ya existe en el espacio.
 *  Devuelve true si el conjunto cambió. */
export function applyTagChange(site: { id: number; workspace_id?: number | null; owner_id: number }, current: string[], ch: NonNullable<ReturnType<typeof parseTagChange>>): boolean {
  const lc = (s: string) => s.toLowerCase();
  let next = ch.set ? [...ch.set] : [...current];
  for (const a of ch.add) if (!next.some((n) => lc(n) === lc(a))) next.push(a);
  next = next.filter((n) => !ch.remove.some((r) => lc(r) === lc(n)));
  if (next.length > MAX_TAGS) throw new DeployError('err.tooManyTags', { max: MAX_TAGS });
  const sc = db.tagScopeOf(site);
  next = next.map((n) => current.find((c) => lc(c) === lc(n)) ?? db.scopeTagName(sc, n) ?? n);
  const same = next.length === current.length && next.every((n) => current.includes(n));
  if (!same) db.setSiteTags(site.id, next);
  return !same;
}

/** Espacio de etiquetas que pide `q` y si `user` puede editarlo. site = el del sitio; workspace = slug | 'personal'. */
export function resolveTagScope(user: User, q: { workspace?: unknown; site?: unknown }): { scope: db.TagScope; canEdit: boolean } {
  if (typeof q.site === 'string' && q.site) {
    const row = db.getSiteRow(q.site);
    if (!row || !siteAccess(user, row, 'view')) throw new DeployError('err.siteNotFound', 404);
    return { scope: db.tagScopeOf(row), canEdit: siteAccess(user, row, 'edit') };
  }
  const w = q.workspace;
  if (w === undefined || w === null || w === '' || w === '~' || w === 'personal') return { scope: { owner_id: user.id }, canEdit: true };
  if (typeof w !== 'string') throw new DeployError('err.invalidField', { field: 'workspace' });
  const ws = workspaceFor(user, w);
  return { scope: { workspace_id: ws.id }, canEdit: siteAccess(user, { owner_id: 0, workspace_id: ws.id }, 'edit') };
}

export function listTags(user: User, q: { workspace?: unknown; site?: unknown }) {
  return db.listScopeTags(resolveTagScope(user, q).scope);
}

/** Cambia el color o el nombre de una etiqueta en todo su espacio (editor o más). */
export function updateTag(user: User, b: Record<string, unknown>): { name: string; color: TagColor; sites: number } {
  const { scope, canEdit } = resolveTagScope(user, b);
  if (!canEdit) throw new DeployError('err.workspaceRole', 403);
  const name = normTag(b.name);
  const existing = db.scopeTagName(scope, name);
  if (!existing) throw new DeployError('err.tagNotFound', { tag: name }, 404);
  if (b.color !== undefined && !db.isTagColor(b.color)) throw new DeployError('err.invalidField', { field: 'color' });
  let final = existing;
  let sites = 0;
  if (b.new_name !== undefined && b.new_name !== null && b.new_name !== '') {
    const to = normTag(b.new_name);
    if (to !== existing) {
      final = db.scopeTagName(scope, to) && to.toLowerCase() !== existing.toLowerCase() ? db.scopeTagName(scope, to)! : to;
      sites = db.renameScopeTag(scope, existing, final);
    }
  }
  if (db.isTagColor(b.color)) db.setTagColor(scope, final, b.color);
  return { name: final, color: db.getTagColor(scope, final), sites };
}
