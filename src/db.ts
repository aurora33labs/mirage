import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { User, UserRow, Site, SiteRow, SiteTag, TagColor, SiteVersion, ApiToken, TokenScope, Usage, UserLimits } from './types.ts';
import { DEFAULT_QUOTA_MB, DEFAULT_MAX_SITES } from './config.ts';

export const DATA_DIR = resolve(process.env.DATA_DIR || '/data');
export const SITES_DIR = join(DATA_DIR, 'sites');
export const TMP_DIR = join(DATA_DIR, 'tmp');
// Versiones anteriores: dentro de DATA_DIR (mismo filesystem que sites/ para poder usar rename).
export const VERSIONS_DIR = join(DATA_DIR, 'versions');
// Papelera: trash/<id>/current (contenido) y trash/<id>/versions (versiones). Mismo filesystem.
export const TRASH_DIR = join(DATA_DIR, 'trash');

try {
  mkdirSync(SITES_DIR, { recursive: true });
  mkdirSync(TMP_DIR, { recursive: true });
  mkdirSync(VERSIONS_DIR, { recursive: true });
  mkdirSync(TRASH_DIR, { recursive: true });
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') {
    const uid = process.getuid?.();
    console.error(
      `\n[mirage] No se puede escribir en DATA_DIR=${DATA_DIR} (${err.code}). ` +
        `El proceso corre con uid ${uid}; da permisos de escritura a ese usuario sobre el volumen ` +
        `(p.ej. chown -R ${uid}:${uid} ${DATA_DIR}) o arranca el contenedor con su entrypoint como root.\n`,
    );
  }
  throw e;
}

export const db = new DatabaseSync(join(DATA_DIR, 'db.sqlite'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_used TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','password')),
  pass_hash TEXT,
  sandbox INTEGER NOT NULL DEFAULT 1,
  size INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS sites_owner ON sites(owner_id);
`);

// ---------- migraciones (aditivas e idempotentes) ----------
function addColumn(table: string, col: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (cols.some((c) => c.name === col)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  console.log(`[db] migración: ${table}.${col} añadida`);
}
addColumn('sites', 'expires_at', 'TEXT NULL');
addColumn('sites', 'views', 'INTEGER NOT NULL DEFAULT 0');
addColumn('sites', 'last_view_at', 'TEXT NULL');
addColumn('users', 'locale', 'TEXT NULL'); // NULL = automático (navegador)
addColumn('users', 'disabled', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'avatar', 'TEXT NULL'); // "<id>:<color>"; NULL = uno determinista
addColumn('users', 'quota_mb', 'INTEGER NULL'); // NULL = DEFAULT_QUOTA_MB
addColumn('users', 'max_sites', 'INTEGER NULL'); // NULL = DEFAULT_MAX_SITES
addColumn('sites', 'deleted_at', 'TEXT NULL'); // papelera
addColumn('sites', 'deleted_reason', 'TEXT NULL'); // 'user' | 'expired' | 'admin'
addColumn('sites', 'deleted_slug', 'TEXT NULL'); // slug original; en papelera `slug` pasa a '~<id>' para liberarlo
addColumn('api_tokens', 'scope', "TEXT NOT NULL DEFAULT 'full'"); // 'full' | 'publish'
addColumn('api_tokens', 'expires_at', 'TEXT NULL');
db.exec(`
CREATE TABLE IF NOT EXISTS workspaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  quota_mb INTEGER NULL,
  max_sites INTEGER NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS workspace_members_user ON workspace_members(user_id);
`);
// Sitio de un workspace: `slug` guarda la referencia completa "<ws>/<nombre>" (única global, igual que antes),
// así las carpetas (sites/<ws>/<nombre>), locks, cookies y redirecciones siguen funcionando por slug.
addColumn('sites', 'workspace_id', 'INTEGER NULL REFERENCES workspaces(id) ON DELETE SET NULL');
addColumn('workspaces', 'icon', 'TEXT NULL');
// Nota interna del proyecto (solo panel/API/MCP; nunca en /s/*) y etiquetas libres por espacio
addColumn('sites', 'note', 'TEXT NULL');
addColumn('sites', 'note_by', 'INTEGER NULL'); // usuario que la editó por última vez
addColumn('sites', 'note_at', 'TEXT NULL'); // "<figura>:<color>"; NULL = uno determinista (views/wsicons.ts)
db.exec(`
CREATE INDEX IF NOT EXISTS sites_workspace ON sites(workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sites_expires ON sites(expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS site_tags (
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (site_id, name)
);
CREATE INDEX IF NOT EXISTS site_tags_name ON site_tags(name);
-- Color de una etiqueta dentro de un espacio ('w:<workspace_id>' o 'u:<owner_id>' para Personal)
CREATE TABLE IF NOT EXISTS tag_colors (
  scope TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  color TEXT NOT NULL,
  PRIMARY KEY (scope, name)
);
CREATE TABLE IF NOT EXISTS site_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (site_id, n)
);
CREATE TABLE IF NOT EXISTS slug_redirects (
  old_slug TEXT PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
`);

export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
/** ISO UTC (mismo formato que now()) a `seconds` segundos de ahora; null si seconds = 0 (nunca). */
export const isoIn = (seconds: number): string | null => (seconds > 0 ? isoAt(seconds) : null);
/** ISO UTC a `seconds` de ahora (negativo = en el pasado). */
export const isoAt = (seconds: number): string => new Date(Date.now() + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

// ---------- users ----------
const USER_COLS = 'id, email, name, role, locale, disabled, avatar, created_at';
/** SQLite devuelve `disabled` como 0/1: lo pasamos a boolean para la API. */
function toUser<T extends User | undefined>(r: T): T {
  if (r) (r as User).disabled = !!(r as unknown as { disabled: number }).disabled;
  return r;
}

export function countUsers(): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}
export function countAdmins(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number }).n;
}
export function getUser(id: number): User | undefined {
  return toUser(db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(id) as User | undefined);
}
export function getUserRowByEmail(email: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
}
export function getUserRow(id: number): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}
export function listUsers(): User[] {
  return (db.prepare(`SELECT ${USER_COLS} FROM users ORDER BY id`).all() as User[]).map(toUser);
}
export function createUser(u: { email: string; name: string; pass_hash: string; role: 'admin' | 'user' }): User {
  const r = db
    .prepare('INSERT INTO users (email, name, pass_hash, role, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(u.email, u.name, u.pass_hash, u.role, now());
  return getUser(Number(r.lastInsertRowid))!;
}
export function updateUser(id: number, f: { name?: string; role?: 'admin' | 'user'; pass_hash?: string }): void {
  if (f.name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(f.name, id);
  if (f.role !== undefined) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(f.role, id);
  if (f.pass_hash !== undefined) db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(f.pass_hash, id);
}
export function setUserLocale(id: number, locale: string | null): void {
  db.prepare('UPDATE users SET locale = ? WHERE id = ?').run(locale, id);
}
/** Admins que pueden entrar (no desactivados): los guardas de "último admin" cuentan solo estos. */
export function countActiveAdmins(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0").get() as { n: number }).n;
}
export function setUserDisabled(id: number, disabled: boolean): void {
  db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
}
export function updateProfile(id: number, f: { name?: string; email?: string; avatar?: string | null }): void {
  if (f.name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(f.name, id);
  if (f.email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(f.email, id);
  if (f.avatar !== undefined) db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(f.avatar, id);
}
export function deleteUser(id: number): void {
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
}

// ---------- sessions ----------
export function createSession(token_hash: string, user_id: number, expires: number): void {
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)').run(token_hash, user_id, expires);
}
export function getSessionUser(token_hash: string): User | undefined {
  return toUser(
    db
      .prepare(
        `SELECT u.id, u.email, u.name, u.role, u.locale, u.disabled, u.avatar, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires > ? AND u.disabled = 0`,
      )
      .get(token_hash, Date.now()) as User | undefined,
  );
}
export function deleteSession(token_hash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(token_hash);
}
export function deleteUserSessions(user_id: number, exceptHash?: string): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user_id, exceptHash ?? '');
}
export function deleteUserApiTokens(user_id: number): void {
  db.prepare('DELETE FROM api_tokens WHERE user_id = ?').run(user_id);
}
export function purgeExpiredSessions(): void {
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
}

// ---------- api tokens ----------
export function createApiToken(
  user_id: number,
  name: string,
  prefix: string,
  token_hash: string,
  scope: TokenScope = 'full',
  expires_at: string | null = null,
): void {
  db.prepare(
    'INSERT INTO api_tokens (user_id, name, prefix, token_hash, created_at, scope, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(user_id, name, prefix, token_hash, now(), scope, expires_at);
}
export function listApiTokens(user_id: number): ApiToken[] {
  return db
    .prepare('SELECT id, name, prefix, scope, expires_at, last_used, created_at FROM api_tokens WHERE user_id = ? ORDER BY id DESC')
    .all(user_id) as ApiToken[];
}
export function deleteApiToken(id: number, user_id: number): boolean {
  return Number(db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(id, user_id).changes) > 0;
}
/** Usuario y alcance de un token válido: no caducado y con el usuario activo. */
export function getApiTokenAuth(token_hash: string): { user: User; scope: TokenScope } | undefined {
  const row = db
    .prepare(
      `SELECT t.id, t.user_id, t.scope FROM api_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND u.disabled = 0 AND (t.expires_at IS NULL OR t.expires_at > ?)`,
    )
    .get(token_hash, now()) as { id: number; user_id: number; scope: string } | undefined;
  if (!row) return undefined;
  db.prepare('UPDATE api_tokens SET last_used = ? WHERE id = ?').run(now(), row.id);
  const user = getUser(row.user_id);
  return user ? { user, scope: row.scope === 'publish' ? 'publish' : 'full' } : undefined;
}
export function getApiTokenUser(token_hash: string): User | undefined {
  return getApiTokenAuth(token_hash)?.user;
}
export function purgeExpiredApiTokens(): void {
  db.prepare('DELETE FROM api_tokens WHERE expires_at IS NOT NULL AND expires_at <= ?').run(now());
}

// ---------- sites ----------
/** Espacio de un sitio para etiquetas: 'w:<workspace_id>' o 'u:<owner_id>' (Personal). */
const SCOPE_SQL = `CASE WHEN s.workspace_id IS NULL THEN 'u:' || s.owner_id ELSE 'w:' || s.workspace_id END`;
const SITE_SELECT = `SELECT s.*, u.email AS owner_email, u.role AS owner_role, w.slug AS workspace_slug, w.name AS workspace_name,
  nb.name AS note_by_name, nb.email AS note_by_email,
  (SELECT group_concat(old_slug, ' ') FROM slug_redirects r WHERE r.site_id = s.id) AS redirects_list,
  (SELECT COUNT(*) FROM site_versions v WHERE v.site_id = s.id) AS versions,
  (SELECT json_group_array(json_array(st.name, tc.color)) FROM site_tags st
    LEFT JOIN tag_colors tc ON tc.scope = ${SCOPE_SQL} AND tc.name = st.name WHERE st.site_id = s.id) AS tags_json
  FROM sites s LEFT JOIN users u ON u.id = s.owner_id LEFT JOIN workspaces w ON w.id = s.workspace_id
  LEFT JOIN users nb ON nb.id = s.note_by`;

/** Sandbox real: solo los sitios de un admin pueden ir sin sandbox (comparten origen con el panel).
 *  Si el dueño deja de ser admin o el sitio se transfiere, vuelve a aplicarse sin tocar la fila. */
export function effectiveSandbox(r: { sandbox: number; owner_role?: string | null }): boolean {
  return !!r.sandbox || r.owner_role !== 'admin';
}

export function toSite(r: SiteRow): Site {
  return {
    id: r.id,
    slug: r.slug,
    owner_id: r.owner_id,
    owner_email: r.owner_email,
    owner_role: r.owner_role ?? null,
    title: r.title,
    visibility: r.visibility,
    sandbox: effectiveSandbox(r),
    size: r.size,
    files: r.files,
    updated_at: r.updated_at,
    expires_at: r.expires_at ?? null,
    views: r.views ?? 0,
    last_view_at: r.last_view_at ?? null,
    versions: r.versions ?? 0,
    redirects: r.redirects_list ? r.redirects_list.split(' ') : [],
    workspace: r.workspace_id && r.workspace_slug ? { id: r.workspace_id, slug: r.workspace_slug, name: r.workspace_name || r.workspace_slug } : null,
    name: r.slug.slice(r.slug.indexOf('/') + 1),
    note: r.note ?? null,
    note_by: r.note && r.note_by ? { name: r.note_by_name || '', email: r.note_by_email || '' } : null,
    note_at: r.note ? (r.note_at ?? null) : null,
    tags: parseTags(r.tags_json),
  };
}
function parseTags(json: string | null | undefined): SiteTag[] {
  if (!json) return [];
  try {
    return (JSON.parse(json) as [string, string | null][])
      .map(([name, color]) => ({ name, color: isTagColor(color) ? color : defaultTagColor(name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  } catch {
    return [];
  }
}
/** true si el sitio tiene expiración y ya pasó. */
export function isExpired(r: { expires_at: string | null }): boolean {
  return !!r.expires_at && r.expires_at <= now();
}
export function getSiteRow(slug: string): SiteRow | undefined {
  return db.prepare(`${SITE_SELECT} WHERE s.slug = ? AND s.deleted_at IS NULL`).get(slug) as SiteRow | undefined;
}
export function listSites(owner_id?: number): Site[] {
  const rows =
    owner_id === undefined
      ? db.prepare(`${SITE_SELECT} WHERE s.deleted_at IS NULL ORDER BY s.updated_at DESC`).all()
      : db.prepare(`${SITE_SELECT} WHERE s.owner_id = ? AND s.deleted_at IS NULL ORDER BY s.updated_at DESC`).all(owner_id);
  return (rows as SiteRow[]).map(toSite);
}
/** Sitios que ve un usuario: los personales suyos y los de los workspaces de los que es miembro. */
export function listSitesVisibleTo(user_id: number): Site[] {
  return (
    db
      .prepare(
        `${SITE_SELECT} WHERE s.deleted_at IS NULL AND ((s.workspace_id IS NULL AND s.owner_id = ?)
         OR s.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = ?)) ORDER BY s.updated_at DESC`,
      )
      .all(user_id, user_id) as SiteRow[]
  ).map(toSite);
}
/** Sitios personales (fuera de workspaces) de un usuario. */
export function listSiteSlugsByOwner(owner_id: number): string[] {
  return (
    db.prepare('SELECT slug FROM sites WHERE owner_id = ? AND deleted_at IS NULL AND workspace_id IS NULL').all(owner_id) as { slug: string }[]
  ).map((r) => r.slug);
}
/** Sitios de workspace (vivos o en la papelera) creados por `from` pasan a `to` (al borrar al usuario). */
export function reassignWorkspaceSites(from: number, to: number): void {
  db.prepare('UPDATE sites SET owner_id = ? WHERE owner_id = ? AND workspace_id IS NOT NULL').run(to, from);
}
export function createSite(s: {
  slug: string;
  owner_id: number;
  workspace_id?: number | null;
  title: string;
  size: number;
  files: number;
  expires_at?: string | null;
}): void {
  const t = now();
  db.prepare(
    'INSERT INTO sites (slug, owner_id, workspace_id, title, visibility, sandbox, size, files, updated_at, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)',
  ).run(s.slug, s.owner_id, s.workspace_id ?? null, s.title, 'public', s.size, s.files, t, t, s.expires_at ?? null);
}
export function setSiteExpiry(slug: string, expires_at: string | null): void {
  db.prepare('UPDATE sites SET expires_at = ? WHERE slug = ?').run(expires_at, slug);
}
export function countSiteView(id: number): void {
  const t = now();
  db.prepare('UPDATE sites SET views = views + 1, last_view_at = ? WHERE id = ?').run(t, id);
  db.prepare('INSERT INTO site_views_hourly (site_id, hour, n) VALUES (?, ?, 1) ON CONFLICT (site_id, hour) DO UPDATE SET n = n + 1').run(id, t.slice(0, 13));
}
export function listExpiredSlugs(): string[] {
  return (
    db.prepare('SELECT slug FROM sites WHERE expires_at IS NOT NULL AND expires_at <= ? AND deleted_at IS NULL').all(now()) as { slug: string }[]
  ).map((r) => r.slug);
}

// ---------- versiones ----------
export function listVersions(site_id: number): SiteVersion[] {
  return db
    .prepare('SELECT n, size, files, created_at FROM site_versions WHERE site_id = ? ORDER BY n DESC')
    .all(site_id) as SiteVersion[];
}
export function getVersion(site_id: number, n: number): SiteVersion | undefined {
  return db.prepare('SELECT n, size, files, created_at FROM site_versions WHERE site_id = ? AND n = ?').get(site_id, n) as
    | SiteVersion
    | undefined;
}
export function maxVersionN(site_id: number): number {
  return (db.prepare('SELECT COALESCE(MAX(n), 0) AS n FROM site_versions WHERE site_id = ?').get(site_id) as { n: number }).n;
}
export function insertVersion(site_id: number, n: number, size: number, files: number): void {
  db.prepare('INSERT INTO site_versions (site_id, n, size, files, created_at) VALUES (?, ?, ?, ?, ?)').run(
    site_id,
    n,
    size,
    files,
    now(),
  );
}
export function deleteVersion(site_id: number, n: number): void {
  db.prepare('DELETE FROM site_versions WHERE site_id = ? AND n = ?').run(site_id, n);
}
export function updateSiteContent(slug: string, size: number, files: number, title?: string): void {
  if (title !== undefined)
    db.prepare('UPDATE sites SET size = ?, files = ?, title = ?, updated_at = ? WHERE slug = ?').run(size, files, title, now(), slug);
  else db.prepare('UPDATE sites SET size = ?, files = ?, updated_at = ? WHERE slug = ?').run(size, files, now(), slug);
}
export function updateSiteMeta(
  slug: string,
  f: { title?: string; visibility?: 'public' | 'password'; pass_hash?: string | null; sandbox?: boolean },
): void {
  if (f.title !== undefined) db.prepare('UPDATE sites SET title = ? WHERE slug = ?').run(f.title, slug);
  if (f.visibility !== undefined) db.prepare('UPDATE sites SET visibility = ? WHERE slug = ?').run(f.visibility, slug);
  if (f.pass_hash !== undefined) db.prepare('UPDATE sites SET pass_hash = ? WHERE slug = ?').run(f.pass_hash, slug);
  if (f.sandbox !== undefined) db.prepare('UPDATE sites SET sandbox = ? WHERE slug = ?').run(f.sandbox ? 1 : 0, slug);
  db.prepare('UPDATE sites SET updated_at = ? WHERE slug = ?').run(now(), slug);
}
// ---------- nota y etiquetas ----------
export const TAG_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'] as const satisfies readonly TagColor[];
export const isTagColor = (v: unknown): v is TagColor => typeof v === 'string' && (TAG_COLORS as readonly string[]).includes(v);
/** Color inicial de una etiqueta: determinista por nombre (sin distinguir mayúsculas). */
export function defaultTagColor(name: string): TagColor {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return TAG_COLORS[h % TAG_COLORS.length];
}
/** Espacio de etiquetas: un workspace o lo personal de un usuario. */
export type TagScope = { workspace_id: number } | { owner_id: number };
export const tagScopeKey = (sc: TagScope) => ('workspace_id' in sc ? `w:${sc.workspace_id}` : `u:${sc.owner_id}`);
export const tagScopeOf = (s: { workspace_id?: number | null; owner_id: number }): TagScope =>
  s.workspace_id ? { workspace_id: s.workspace_id } : { owner_id: s.owner_id };
/** Sitios del espacio (también los de la papelera, para que conserven sus etiquetas al restaurarse). */
const scopeSites = (sc: TagScope): [string, number] =>
  'workspace_id' in sc
    ? ['SELECT id FROM sites WHERE workspace_id = ?', sc.workspace_id]
    : ['SELECT id FROM sites WHERE workspace_id IS NULL AND owner_id = ?', sc.owner_id];

export function setSiteNote(site_id: number, note: string | null, by: number): void {
  db.prepare('UPDATE sites SET note = ?, note_by = ?, note_at = ? WHERE id = ?').run(note, note ? by : null, note ? now() : null, site_id);
}
export function setSiteTags(site_id: number, names: string[]): void {
  db.prepare('DELETE FROM site_tags WHERE site_id = ?').run(site_id);
  const ins = db.prepare('INSERT OR IGNORE INTO site_tags (site_id, name) VALUES (?, ?)');
  for (const n of names) ins.run(site_id, n);
}
/** Etiquetas usadas en un espacio (por sitios vivos), con su color y cuántos sitios la llevan. */
export function listScopeTags(sc: TagScope): { name: string; color: TagColor; count: number }[] {
  const [sub, id] = scopeSites(sc);
  const rows = db
    .prepare(
      `SELECT st.name AS name, COUNT(*) AS count, tc.color AS color FROM site_tags st
       JOIN sites s ON s.id = st.site_id AND s.deleted_at IS NULL
       LEFT JOIN tag_colors tc ON tc.scope = ? AND tc.name = st.name
       WHERE st.site_id IN (${sub}) GROUP BY st.name ORDER BY st.name`,
    )
    .all(tagScopeKey(sc), id) as { name: string; count: number; color: string | null }[];
  return rows.map((r) => ({ name: r.name, count: r.count, color: isTagColor(r.color) ? r.color : defaultTagColor(r.name) }));
}
/** Nombre con el que ya existe la etiqueta en el espacio (para conservar mayúsculas), o undefined. */
export function scopeTagName(sc: TagScope, name: string): string | undefined {
  const [sub, id] = scopeSites(sc);
  return (db.prepare(`SELECT name FROM site_tags WHERE name = ? AND site_id IN (${sub}) LIMIT 1`).get(name, id) as { name: string } | undefined)?.name;
}
export function getTagColor(sc: TagScope, name: string): TagColor {
  const r = db.prepare('SELECT color FROM tag_colors WHERE scope = ? AND name = ?').get(tagScopeKey(sc), name) as { color: string } | undefined;
  return isTagColor(r?.color) ? r.color : defaultTagColor(name);
}
export function setTagColor(sc: TagScope, name: string, color: TagColor): void {
  db.prepare('INSERT INTO tag_colors (scope, name, color) VALUES (?, ?, ?) ON CONFLICT (scope, name) DO UPDATE SET color = excluded.color').run(
    tagScopeKey(sc),
    name,
    color,
  );
}
/** Renombra una etiqueta en todo el espacio; si `to` ya existe, se fusionan. Devuelve cuántos sitios cambiaron. */
export function renameScopeTag(sc: TagScope, from: string, to: string): number {
  const [sub, id] = scopeSites(sc);
  const key = tagScopeKey(sc);
  let changed = 0;
  db.exec('BEGIN');
  try {
    const color = getTagColor(sc, from);
    const hadTarget = !!db.prepare('SELECT 1 FROM tag_colors WHERE scope = ? AND name = ?').get(key, to);
    changed = Number(db.prepare(`UPDATE OR IGNORE site_tags SET name = ? WHERE name = ? AND site_id IN (${sub})`).run(to, from, id).changes);
    if (from.toLowerCase() !== to.toLowerCase()) {
      // Los que ya tenían `to` (fusión): sobra la vieja
      changed += Number(db.prepare(`DELETE FROM site_tags WHERE name = ? AND site_id IN (${sub})`).run(from, id).changes);
      db.prepare('DELETE FROM tag_colors WHERE scope = ? AND name = ?').run(key, from);
    }
    if (!hadTarget || from.toLowerCase() === to.toLowerCase()) setTagColor(sc, to, color);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return changed;
}

export function deleteSiteRow(slug: string): void {
  db.prepare('DELETE FROM sites WHERE slug = ?').run(slug);
}

// ---------- papelera ----------
// Un sitio en la papelera conserva su fila (y sus versiones) con deleted_at; su slug pasa a '~<id>'
// (no pasa SLUG_RE, así que nunca se sirve) y el original queda en deleted_slug.
export type TrashRow = {
  id: number;
  slug: string; // '~<id>'
  deleted_slug: string;
  title: string;
  owner_id: number;
  owner_email?: string;
  workspace_id: number | null;
  workspace_slug: string | null;
  size: number;
  files: number;
  versions: number;
  expires_at: string | null;
  deleted_at: string;
  deleted_reason: 'user' | 'expired' | 'admin';
};
const TRASH_SELECT = `SELECT s.id, s.slug, s.deleted_slug, s.title, s.owner_id, u.email AS owner_email, s.size, s.files,
  s.expires_at, s.deleted_at, s.deleted_reason, s.workspace_id, w.slug AS workspace_slug,
  (SELECT COUNT(*) FROM site_versions v WHERE v.site_id = s.id) AS versions
  FROM sites s LEFT JOIN users u ON u.id = s.owner_id LEFT JOIN workspaces w ON w.id = s.workspace_id WHERE s.deleted_at IS NOT NULL`;

/** Manda la fila a la papelera (libera el slug). `newOwner`: reasigna el dueño (al borrar un usuario). */
export function trashSiteRow(id: number, reason: 'user' | 'expired' | 'admin', newOwner?: number): void {
  db.prepare(
    `UPDATE sites SET deleted_at = ?, deleted_reason = ?, deleted_slug = slug, slug = ?, owner_id = COALESCE(?, owner_id)
     WHERE id = ? AND deleted_at IS NULL`,
  ).run(now(), reason, `~${id}`, newOwner ?? null, id);
}
export function getTrashRow(id: number): TrashRow | undefined {
  return db.prepare(`${TRASH_SELECT} AND s.id = ?`).get(id) as TrashRow | undefined;
}
/** Papelera: toda (sin argumento) o la de un usuario: sus sitios personales y los de los workspaces donde es dueño. */
export function listTrash(user_id?: number): TrashRow[] {
  return (
    user_id === undefined
      ? db.prepare(`${TRASH_SELECT} ORDER BY s.deleted_at DESC`).all()
      : db
          .prepare(
            `${TRASH_SELECT} AND ((s.workspace_id IS NULL AND s.owner_id = ?) OR s.workspace_id IN
             (SELECT workspace_id FROM workspace_members WHERE user_id = ? AND role = 'owner')) ORDER BY s.deleted_at DESC`,
          )
          .all(user_id, user_id)
  ) as TrashRow[];
}
/** Ids que entraron a la papelera en o antes de `before` (ISO). */
export function listTrashBefore(before: string): number[] {
  return (db.prepare('SELECT id FROM sites WHERE deleted_at IS NOT NULL AND deleted_at <= ?').all(before) as { id: number }[]).map((r) => r.id);
}
/** ¿Alguna fila usa este slug? (los de la papelera usan '~<id>', así que no cuentan). */
export function slugInUse(slug: string): boolean {
  return !!db.prepare('SELECT 1 FROM sites WHERE slug = ?').get(slug);
}
export function restoreSiteRow(id: number, slug: string, expires_at: string | null, workspace_id: number | null): void {
  db.prepare(
    'UPDATE sites SET slug = ?, workspace_id = ?, deleted_at = NULL, deleted_reason = NULL, deleted_slug = NULL, expires_at = ? WHERE id = ? AND deleted_at IS NOT NULL',
  ).run(slug, workspace_id, expires_at, id);
}
/** Deshace restoreSiteRow (si mover los archivos falló). */
export function reTrashRow(r: TrashRow): void {
  db.prepare('UPDATE sites SET slug = ?, workspace_id = ?, deleted_at = ?, deleted_reason = ?, deleted_slug = ?, expires_at = ? WHERE id = ?').run(
    r.slug,
    r.workspace_id,
    r.deleted_at,
    r.deleted_reason,
    r.deleted_slug,
    r.expires_at,
    r.id,
  );
}
/** Pasa a `to` los sitios de la papelera de `from` (antes de borrar al usuario `from`). */
export function reassignTrash(from: number, to: number): void {
  db.prepare('UPDATE sites SET owner_id = ? WHERE owner_id = ? AND deleted_at IS NOT NULL').run(to, from);
}
export function deleteSiteById(id: number): void {
  db.prepare('DELETE FROM sites WHERE id = ?').run(id);
}
/** Slugs de los sitios vivos (para detectar carpetas huérfanas en SITES_DIR). */
export function liveSlugs(): Set<string> {
  return new Set((db.prepare('SELECT slug FROM sites WHERE deleted_at IS NULL').all() as { slug: string }[]).map((r) => r.slug));
}
/** Fila más reciente de la papelera cuyo slug original era `slug`. */
export function trashIdByOriginalSlug(slug: string): number | undefined {
  const r = db.prepare('SELECT id FROM sites WHERE deleted_at IS NOT NULL AND deleted_slug = ? ORDER BY deleted_at DESC LIMIT 1').get(slug) as
    | { id: number }
    | undefined;
  return r?.id;
}

// ---------- cuotas y uso ----------
// Uso = tamaño actual de los sitios vivos + sus versiones guardadas. La papelera no cuenta.
// Los sitios de un workspace cuentan para el workspace, no para quien los creó.
const USAGE_COLS = `COUNT(*) AS sites,
  COALESCE(SUM(s.size), 0) + COALESCE(SUM((SELECT COALESCE(SUM(v.size), 0) FROM site_versions v WHERE v.site_id = s.id)), 0) AS bytes`;
const USAGE_SQL = `SELECT s.owner_id AS id, ${USAGE_COLS} FROM sites s WHERE s.deleted_at IS NULL AND s.workspace_id IS NULL`;
const WS_USAGE_SQL = `SELECT s.workspace_id AS id, ${USAGE_COLS} FROM sites s WHERE s.deleted_at IS NULL AND s.workspace_id IS NOT NULL`;

export function getUserLimits(id: number): UserLimits {
  const r = db.prepare('SELECT quota_mb, max_sites FROM users WHERE id = ?').get(id) as UserLimits | undefined;
  return r ? { quota_mb: r.quota_mb ?? null, max_sites: r.max_sites ?? null } : { quota_mb: null, max_sites: null };
}
export function setUserLimits(id: number, f: Partial<UserLimits>): void {
  if (f.quota_mb !== undefined) db.prepare('UPDATE users SET quota_mb = ? WHERE id = ?').run(f.quota_mb, id);
  if (f.max_sites !== undefined) db.prepare('UPDATE users SET max_sites = ? WHERE id = ?').run(f.max_sites, id);
}
/** Límites efectivos: el del usuario ?? el de la instancia; 0 = ilimitado (null). */
export function effectiveLimits(l: UserLimits): { quota_bytes: number | null; max_sites: number | null } {
  const q = l.quota_mb ?? DEFAULT_QUOTA_MB;
  const m = l.max_sites ?? DEFAULT_MAX_SITES;
  return { quota_bytes: q > 0 ? Math.round(q * 1024 * 1024) : null, max_sites: m > 0 ? Math.floor(m) : null };
}
function bytesOf(id: number): { bytes: number; sites: number } {
  const r = db.prepare(`${USAGE_SQL} AND s.owner_id = ?`).get(id) as { bytes: number | null; sites: number } | undefined;
  return { bytes: Number(r?.bytes ?? 0), sites: Number(r?.sites ?? 0) };
}
/** Uso de un usuario con sus límites efectivos. */
export function userUsage(id: number): Usage {
  return { ...bytesOf(id), ...effectiveLimits(getUserLimits(id)) };
}
/** Uso de todos los usuarios: id → Usage + límites guardados en su fila (para el panel de admin). */
export function usageByUser(): Map<number, Usage & { limits: UserLimits }> {
  const rows = db.prepare(`${USAGE_SQL} GROUP BY s.owner_id`).all() as { id: number; bytes: number; sites: number }[];
  const bytes = new Map(rows.map((r) => [r.id, { bytes: Number(r.bytes), sites: Number(r.sites) }]));
  const out = new Map<number, Usage & { limits: UserLimits }>();
  for (const u of db.prepare('SELECT id, quota_mb, max_sites FROM users').all() as ({ id: number } & UserLimits)[]) {
    const limits = { quota_mb: u.quota_mb ?? null, max_sites: u.max_sites ?? null };
    out.set(u.id, { ...(bytes.get(u.id) ?? { bytes: 0, sites: 0 }), ...effectiveLimits(limits), limits });
  }
  return out;
}

// ---------- workspaces ----------
export type WorkspaceRole = 'owner' | 'editor' | 'viewer';
export type WorkspaceRow = { id: number; slug: string; name: string; icon: string | null; quota_mb: number | null; max_sites: number | null; created_at: string };
export type WorkspaceMember = { user_id: number; email: string; name: string; avatar: string | null; role: WorkspaceRole; created_at: string };

export function getWorkspace(id: number): WorkspaceRow | undefined {
  return db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRow | undefined;
}
export function getWorkspaceBySlug(slug: string): WorkspaceRow | undefined {
  return db.prepare('SELECT * FROM workspaces WHERE slug = ?').get(slug) as WorkspaceRow | undefined;
}
export function listWorkspaces(): WorkspaceRow[] {
  return db.prepare('SELECT * FROM workspaces ORDER BY name COLLATE NOCASE, slug').all() as WorkspaceRow[];
}
/** Workspaces de los que es miembro un usuario, con su rol. */
export function listUserWorkspaces(user_id: number): (WorkspaceRow & { role: WorkspaceRole })[] {
  return db
    .prepare(
      `SELECT w.*, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
       WHERE m.user_id = ? ORDER BY w.name COLLATE NOCASE, w.slug`,
    )
    .all(user_id) as (WorkspaceRow & { role: WorkspaceRole })[];
}
export function createWorkspace(slug: string, name: string, icon: string | null = null): WorkspaceRow {
  db.prepare('INSERT INTO workspaces (slug, name, icon, created_at) VALUES (?, ?, ?, ?)').run(slug, name, icon, now());
  return getWorkspaceBySlug(slug)!;
}
export function updateWorkspace(id: number, f: { name?: string; icon?: string | null; quota_mb?: number | null; max_sites?: number | null }): void {
  if (f.name !== undefined) db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(f.name, id);
  if (f.icon !== undefined) db.prepare('UPDATE workspaces SET icon = ? WHERE id = ?').run(f.icon, id);
  if (f.quota_mb !== undefined) db.prepare('UPDATE workspaces SET quota_mb = ? WHERE id = ?').run(f.quota_mb, id);
  if (f.max_sites !== undefined) db.prepare('UPDATE workspaces SET max_sites = ? WHERE id = ?').run(f.max_sites, id);
}
export function deleteWorkspaceRow(id: number): void {
  db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
}
export function workspaceRole(workspace_id: number, user_id: number): WorkspaceRole | null {
  const r = db.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(workspace_id, user_id) as
    | { role: WorkspaceRole }
    | undefined;
  return r?.role ?? null;
}
export function listMembers(workspace_id: number): WorkspaceMember[] {
  return db
    .prepare(
      `SELECT m.user_id, u.email, u.name, u.avatar, m.role, m.created_at FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.email`,
    )
    .all(workspace_id) as WorkspaceMember[];
}
export function setMember(workspace_id: number, user_id: number, role: WorkspaceRole): void {
  db.prepare(
    `INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`,
  ).run(workspace_id, user_id, role, now());
}
export function removeMember(workspace_id: number, user_id: number): boolean {
  return Number(db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(workspace_id, user_id).changes) > 0;
}
/** Cantidad de miembros y sitios vivos por workspace. */
export function workspaceCounts(): Map<number, { members: number; sites: number }> {
  const out = new Map<number, { members: number; sites: number }>();
  for (const r of db
    .prepare(
      `SELECT w.id, (SELECT COUNT(*) FROM workspace_members m WHERE m.workspace_id = w.id) AS members,
       (SELECT COUNT(*) FROM sites s WHERE s.workspace_id = w.id AND s.deleted_at IS NULL) AS sites FROM workspaces w`,
    )
    .all() as { id: number; members: number; sites: number }[])
    out.set(r.id, { members: Number(r.members), sites: Number(r.sites) });
  return out;
}
/** Uso de un workspace con sus límites efectivos (los de la instancia si no tiene propios). */
export function workspaceUsage(id: number): Usage {
  const r = db.prepare(`${WS_USAGE_SQL} AND s.workspace_id = ?`).get(id) as { bytes: number | null; sites: number } | undefined;
  const w = getWorkspace(id);
  return {
    bytes: Number(r?.bytes ?? 0),
    sites: Number(r?.sites ?? 0),
    ...effectiveLimits({ quota_mb: w?.quota_mb ?? null, max_sites: w?.max_sites ?? null }),
  };
}
/** Ids de los sitios vivos de un workspace. */
export function workspaceSiteRows(workspace_id: number): SiteRow[] {
  return db.prepare(`${SITE_SELECT} WHERE s.workspace_id = ? AND s.deleted_at IS NULL`).all(workspace_id) as SiteRow[];
}
/** ¿Hay redirecciones bajo el prefijo `top/` (p. ej. de un workspace renombrado)? */
export function redirectPrefixInUse(top: string): boolean {
  return !!db.prepare("SELECT 1 FROM slug_redirects WHERE substr(old_slug, 1, ?) = ? LIMIT 1").get(top.length + 1, `${top}/`);
}
/** ¿El primer segmento de /s/ está ocupado por un sitio personal, un workspace o una redirección? */
export function topSegmentInUse(top: string): boolean {
  return (
    !!getWorkspaceBySlug(top) ||
    !!db.prepare('SELECT 1 FROM sites WHERE slug = ?').get(top) ||
    !!db.prepare('SELECT 1 FROM slug_redirects WHERE old_slug = ?').get(top) ||
    redirectPrefixInUse(top)
  );
}
/** Renombra un workspace: slugs de sus sitios (vivos y en la papelera) y redirecciones viejo → nuevo, en una transacción. */
export function renameWorkspaceRows(id: number, old: string, slug: string): void {
  const len = old.length + 2; // posición tras "old/"
  db.exec('BEGIN');
  try {
    const live = db.prepare('SELECT id, slug FROM sites WHERE workspace_id = ? AND deleted_at IS NULL').all(id) as { id: number; slug: string }[];
    db.prepare('UPDATE workspaces SET slug = ? WHERE id = ?').run(slug, id);
    db.prepare(`UPDATE sites SET slug = ? || '/' || substr(slug, ?) WHERE workspace_id = ? AND deleted_at IS NULL`).run(slug, len, id);
    db.prepare(
      `UPDATE sites SET deleted_slug = ? || '/' || substr(deleted_slug, ?) WHERE workspace_id = ? AND deleted_at IS NOT NULL AND substr(deleted_slug, 1, ?) = ?`,
    ).run(slug, len, id, len - 1, `${old}/`);
    const ins = db.prepare('INSERT OR REPLACE INTO slug_redirects (old_slug, site_id, created_at) VALUES (?, ?, ?)');
    for (const s of live) ins.run(s.slug, s.id, now());
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
/** Borra las redirecciones bajo `top/` (al borrar un workspace). */
export function deleteRedirectPrefix(top: string): void {
  db.prepare('DELETE FROM slug_redirects WHERE substr(old_slug, 1, ?) = ?').run(top.length + 1, `${top}/`);
}

// ---------- slugs anteriores (renombrar) ----------
/** Slug actual del sitio vivo al que redirige `old`, si existe. */
export function redirectTarget(old: string): string | undefined {
  const r = db
    .prepare('SELECT s.slug FROM slug_redirects r JOIN sites s ON s.id = r.site_id WHERE r.old_slug = ? AND s.deleted_at IS NULL')
    .get(old) as { slug: string } | undefined;
  return r?.slug;
}
/** Dueño del sitio que reserva `old` como redirección (vivo o en papelera). */
export function redirectOwner(old: string): { site_id: number; owner_id: number; workspace_id: number | null } | undefined {
  return db
    .prepare('SELECT r.site_id, s.owner_id, s.workspace_id FROM slug_redirects r JOIN sites s ON s.id = r.site_id WHERE r.old_slug = ?')
    .get(old) as { site_id: number; owner_id: number; workspace_id: number | null } | undefined;
}
export function deleteRedirect(old: string): void {
  db.prepare('DELETE FROM slug_redirects WHERE old_slug = ?').run(old);
}
export function listRedirects(site_id: number): string[] {
  return (db.prepare('SELECT old_slug FROM slug_redirects WHERE site_id = ? ORDER BY created_at DESC').all(site_id) as { old_slug: string }[]).map(
    (r) => r.old_slug,
  );
}
/** Cambia el slug de un sitio y deja `old` como redirección (en una transacción). */
export function renameSiteRow(site_id: number, old: string, slug: string, workspace_id?: number | null): void {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM slug_redirects WHERE old_slug = ?').run(slug); // volver a un nombre anterior propio
    db.prepare('UPDATE sites SET slug = ?, updated_at = ? WHERE id = ?').run(slug, now(), site_id);
    if (workspace_id !== undefined) db.prepare('UPDATE sites SET workspace_id = ? WHERE id = ?').run(workspace_id, site_id);
    db.prepare('INSERT OR REPLACE INTO slug_redirects (old_slug, site_id, created_at) VALUES (?, ?, ?)').run(old, site_id, now());
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
export function setSiteOwner(site_id: number, owner_id: number): void {
  db.prepare('UPDATE sites SET owner_id = ?, updated_at = ? WHERE id = ?').run(owner_id, now(), site_id);
}
/** Bytes de un sitio contando sus versiones guardadas. */
export function siteBytes(site_id: number): number {
  const r = db
    .prepare('SELECT s.size + COALESCE((SELECT SUM(size) FROM site_versions WHERE site_id = s.id), 0) AS b FROM sites s WHERE s.id = ?')
    .get(site_id) as { b: number } | undefined;
  return r?.b ?? 0;
}

// ---------- ajustes de la instancia (clave → valor; p. ej. SMTP) ----------
db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);
export function getSetting(key: string): string | null {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value ?? null;
}
/** null borra la clave. */
export function setSetting(key: string, value: string | null): void {
  if (value === null) db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
}

// ---------- invitaciones y restablecimiento de contraseña ----------
// Solo se guarda el hash del token (como sesiones y tokens de API): una copia de la base no sirve para entrar.
db.exec(`
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  access TEXT NOT NULL DEFAULT '[]',
  token_hash TEXT NOT NULL UNIQUE,
  invited_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT NULL,
  revoked_at TEXT NULL
);
CREATE INDEX IF NOT EXISTS invites_email ON invites(email);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);
`);

/** Acceso que da una invitación: workspaces (por id, sobreviven a un renombrado) con su rol. */
export type InviteAccess = { workspace_id: number; role: WorkspaceRole }[];
export type InviteRow = {
  id: number;
  email: string;
  role: 'admin' | 'user';
  access: string;
  token_hash: string;
  invited_by: number | null;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  inviter_email?: string | null;
  inviter_name?: string | null;
};
const INVITE_SELECT = `SELECT i.*, u.email AS inviter_email, u.name AS inviter_name FROM invites i LEFT JOIN users u ON u.id = i.invited_by`;

export function createInvite(f: { email: string; role: 'admin' | 'user'; access: InviteAccess; token_hash: string; invited_by: number; expires_at: string }): InviteRow {
  const r = db
    .prepare('INSERT INTO invites (email, role, access, token_hash, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(f.email, f.role, JSON.stringify(f.access), f.token_hash, f.invited_by, now(), f.expires_at);
  return getInvite(Number(r.lastInsertRowid))!;
}
export function getInvite(id: number): InviteRow | undefined {
  return db.prepare(`${INVITE_SELECT} WHERE i.id = ?`).get(id) as InviteRow | undefined;
}
export function getInviteByToken(token_hash: string): InviteRow | undefined {
  return db.prepare(`${INVITE_SELECT} WHERE i.token_hash = ?`).get(token_hash) as InviteRow | undefined;
}
/** Invitaciones de los últimos 30 días que no se revocaron (pendientes, caducadas y aceptadas). */
export function listInvites(): InviteRow[] {
  return db
    .prepare(`${INVITE_SELECT} WHERE i.revoked_at IS NULL AND i.created_at > ? ORDER BY i.accepted_at IS NOT NULL, i.created_at DESC`)
    .all(isoAt(-30 * 86400)) as InviteRow[];
}
/** Revoca las pendientes de un email (al invitarlo otra vez la nueva reemplaza a la anterior). */
export function revokePendingInvites(email: string): void {
  db.prepare('UPDATE invites SET revoked_at = ? WHERE email = ? AND accepted_at IS NULL AND revoked_at IS NULL').run(now(), email);
}
export function revokeInvite(id: number): boolean {
  return Number(db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL').run(now(), id).changes) > 0;
}
/** Token nuevo y otras 48 h (el enlace anterior deja de servir). */
export function renewInvite(id: number, token_hash: string, expires_at: string): boolean {
  return (
    Number(
      db.prepare('UPDATE invites SET token_hash = ?, expires_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL').run(token_hash, expires_at, id)
        .changes,
    ) > 0
  );
}
/** Marca la invitación como aceptada si sigue vigente. false = ya usada, revocada o caducada (un solo uso). */
export function claimInvite(id: number): boolean {
  return (
    Number(
      db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?').run(now(), id, now())
        .changes,
    ) > 0
  );
}
/** Acepta la invitación y crea la cuenta con sus membresías, todo o nada. */
export function acceptInvite(inv: InviteRow, u: { name: string; pass_hash: string }): User | undefined {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!claimInvite(inv.id) || getUserRowByEmail(inv.email)) {
      db.exec('ROLLBACK');
      return undefined;
    }
    const user = createUser({ email: inv.email.toLowerCase(), name: u.name, pass_hash: u.pass_hash, role: inv.role });
    for (const a of parseInviteAccess(inv.access)) if (getWorkspace(a.workspace_id)) setMember(a.workspace_id, user.id, a.role);
    db.exec('COMMIT');
    return user;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
export function parseInviteAccess(s: string): InviteAccess {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((a) => a && Number.isInteger(a.workspace_id) && ['owner', 'editor', 'viewer'].includes(a.role)) : [];
  } catch {
    return [];
  }
}

/** Un solo enlace vigente por usuario: crear uno nuevo anula los anteriores. */
export function createPasswordReset(user_id: number, token_hash: string, expires_at: string): void {
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user_id);
  db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(token_hash, user_id, now(), expires_at);
}
/** Usuario activo dueño de un enlace vigente. */
export function getPasswordResetUser(token_hash: string): UserRow | undefined {
  return db
    .prepare(
      `SELECT u.* FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ? AND r.expires_at > ? AND u.disabled = 0`,
    )
    .get(token_hash, now()) as UserRow | undefined;
}
/** Consume el enlace (un solo uso): borra todos los del usuario. false si ya no existía. */
export function consumePasswordReset(token_hash: string, user_id: number): boolean {
  const ok = Number(db.prepare('DELETE FROM password_resets WHERE token_hash = ? AND expires_at > ?').run(token_hash, now()).changes) > 0;
  if (ok) db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user_id);
  return ok;
}
/** Limpieza periódica: enlaces caducados e invitaciones de hace más de 30 días. */
export function purgeExpiredLinks(): void {
  db.prepare('DELETE FROM password_resets WHERE expires_at <= ?').run(now());
  db.prepare('DELETE FROM invites WHERE created_at <= ?').run(isoAt(-30 * 86400));
}

// ---------- estadísticas ----------
// events: una fila por acción sobre un sitio (publicar, renombrar, borrar…). site_slug y workspace/owner se copian
// para que el historial sobreviva al purgado y a los movimientos. Vistas: conteo por hora y sitio (sin datos del
// visitante); por hora para poder agruparlas por día en la zona horaria de quien mira.
db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  site_id INTEGER NULL REFERENCES sites(id) ON DELETE SET NULL,
  site_slug TEXT NOT NULL DEFAULT '',
  workspace_id INTEGER NULL REFERENCES workspaces(id) ON DELETE SET NULL,
  owner_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  bytes INTEGER NULL,
  meta TEXT NULL
);
CREATE INDEX IF NOT EXISTS events_ws ON events(workspace_id, at);
CREATE INDEX IF NOT EXISTS events_owner ON events(owner_id, at);
CREATE INDEX IF NOT EXISTS events_site ON events(site_id, at);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
CREATE TABLE IF NOT EXISTS site_views_hourly (
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  hour TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, hour)
);
CREATE INDEX IF NOT EXISTS site_views_hour ON site_views_hourly(hour);
`);

export type EventType = 'create' | 'publish' | 'rollback' | 'rename' | 'move' | 'settings' | 'delete' | 'expire' | 'restore' | 'purge';
/** Categoría para las gráficas: nuevos, contenido (publicar/rollback) o configuración (lo demás). */
export const EVENT_KIND_SQL = `CASE WHEN e.type = 'create' THEN 'create' WHEN e.type IN ('publish','rollback') THEN 'publish' ELSE 'config' END`;

export function insertEvent(e: {
  type: EventType;
  site_id: number | null;
  site_slug: string;
  workspace_id: number | null;
  owner_id: number | null;
  actor_id: number | null;
  bytes?: number | null;
  meta?: Record<string, unknown> | null;
  at?: string;
}): void {
  db.prepare(
    'INSERT INTO events (at, type, site_id, site_slug, workspace_id, owner_id, actor_id, bytes, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(e.at ?? now(), e.type, e.site_id, e.site_slug, e.workspace_id, e.owner_id, e.actor_id, e.bytes ?? null, e.meta ? JSON.stringify(e.meta) : null);
}

/** Alcance de unas estadísticas, ya autorizado por quien llama (stats.ts). */
export type StatsScope =
  | { kind: 'server' }
  | { kind: 'personal'; userId: number }
  | { kind: 'workspace'; id: number }
  | { kind: 'user'; userId: number; wsIds: number[] }
  | { kind: 'site'; id: number };

/** WHERE (con parámetros) sobre una tabla con columnas id/site_id, workspace_id y owner_id bajo el alias `a`. */
function scopeWhere(sc: StatsScope, a: string, siteCol: string): { sql: string; params: (number | string)[] } {
  switch (sc.kind) {
    case 'server':
      return { sql: '1 = 1', params: [] };
    case 'personal':
      return { sql: `(${a}.workspace_id IS NULL AND ${a}.owner_id = ?)`, params: [sc.userId] };
    case 'workspace':
      return { sql: `${a}.workspace_id = ?`, params: [sc.id] };
    case 'user': {
      const ws = sc.wsIds.length ? ` OR ${a}.workspace_id IN (${sc.wsIds.map(() => '?').join(',')})` : '';
      return { sql: `((${a}.workspace_id IS NULL AND ${a}.owner_id = ?)${ws})`, params: [sc.userId, ...sc.wsIds] };
    }
    case 'site':
      return { sql: `${a}.${siteCol} = ?`, params: [sc.id] };
  }
}
const tzMod = (tzMin: number) => `${tzMin >= 0 ? '+' : '-'}${Math.abs(Math.trunc(tzMin))} minutes`;

/** Conteo diario (en la zona `tzMin`) de nuevos / publicaciones / configuración y vistas desde `from` (ISO UTC). */
export function statsDaily(sc: StatsScope, from: string, tzMin: number): { day: string; create: number; publish: number; config: number; views: number }[] {
  const tz = tzMod(tzMin);
  const ev = scopeWhere(sc, 'e', 'site_id');
  const out = new Map<string, { day: string; create: number; publish: number; config: number; views: number }>();
  const get = (day: string) => {
    let r = out.get(day);
    if (!r) out.set(day, (r = { day, create: 0, publish: 0, config: 0, views: 0 }));
    return r;
  };
  for (const r of db
    .prepare(`SELECT date(e.at, ?) AS day, ${EVENT_KIND_SQL} AS kind, COUNT(*) AS n FROM events e WHERE e.at >= ? AND ${ev.sql} GROUP BY day, kind`)
    .all(tz, from, ...ev.params) as { day: string; kind: 'create' | 'publish' | 'config'; n: number }[])
    get(r.day)[r.kind] += Number(r.n);
  const sw = scopeWhere(sc, 's', 'id');
  for (const r of db
    .prepare(
      `SELECT date(v.hour || ':00:00Z', ?) AS day, SUM(v.n) AS n FROM site_views_hourly v JOIN sites s ON s.id = v.site_id
       WHERE v.hour >= ? AND ${sw.sql} GROUP BY day`,
    )
    .all(tz, from.slice(0, 13), ...sw.params) as { day: string; n: number }[])
    get(r.day).views += Number(r.n);
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** Almacenamiento del alcance: sitios vivos, sus versiones y la papelera; cantidad de sitios y vistas históricas. */
export function statsStorage(sc: StatsScope): { live: number; versions: number; trash: number; sites: number; views_total: number } {
  const sw = scopeWhere(sc, 's', 'id');
  const r = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN s.deleted_at IS NULL THEN s.size END), 0) AS live,
        COALESCE(SUM(CASE WHEN s.deleted_at IS NULL THEN (SELECT COALESCE(SUM(v.size), 0) FROM site_versions v WHERE v.site_id = s.id) END), 0) AS versions,
        COALESCE(SUM(CASE WHEN s.deleted_at IS NOT NULL THEN s.size + (SELECT COALESCE(SUM(v.size), 0) FROM site_versions v WHERE v.site_id = s.id) END), 0) AS trash,
        COUNT(CASE WHEN s.deleted_at IS NULL THEN 1 END) AS sites,
        COALESCE(SUM(CASE WHEN s.deleted_at IS NULL THEN s.views END), 0) AS views_total
       FROM sites s WHERE ${sw.sql}`,
    )
    .get(...sw.params) as Record<string, number>;
  return { live: Number(r.live), versions: Number(r.versions), trash: Number(r.trash), sites: Number(r.sites), views_total: Number(r.views_total) };
}

export type TopSiteRow = { id: number; slug: string; title: string; workspace_slug: string | null; size: number; views: number; views_total: number; publishes: number; changes: number; last_at: string | null };
/** Sitios vivos del alcance con su actividad desde `from`. */
export function statsTopSites(sc: StatsScope, from: string, limit = 10): TopSiteRow[] {
  const sw = scopeWhere(sc, 's', 'id');
  return (
    db
      .prepare(
        `SELECT s.id, s.slug, s.title, w.slug AS workspace_slug, s.size, s.views AS views_total,
          (SELECT COALESCE(SUM(v.n), 0) FROM site_views_hourly v WHERE v.site_id = s.id AND v.hour >= ?) AS views,
          (SELECT COUNT(*) FROM events e WHERE e.site_id = s.id AND e.at >= ? AND e.type IN ('create','publish','rollback')) AS publishes,
          (SELECT COUNT(*) FROM events e WHERE e.site_id = s.id AND e.at >= ? AND e.type NOT IN ('create','publish','rollback')) AS changes,
          (SELECT MAX(e.at) FROM events e WHERE e.site_id = s.id) AS last_at
         FROM sites s LEFT JOIN workspaces w ON w.id = s.workspace_id
         WHERE s.deleted_at IS NULL AND ${sw.sql}
         ORDER BY views DESC, publishes DESC, changes DESC, last_at DESC LIMIT ?`,
      )
      .all(from.slice(0, 13), from, from, ...sw.params, limit) as TopSiteRow[]
  ).map((r) => ({ ...r, size: Number(r.size), views: Number(r.views), views_total: Number(r.views_total), publishes: Number(r.publishes), changes: Number(r.changes) }));
}

export type EventRow = { id: number; at: string; type: EventType; site_id: number | null; site_slug: string; workspace_id: number | null; bytes: number | null; meta: string | null; actor_id: number | null; actor_name: string | null; actor_email: string | null; actor_avatar: string | null };
export function statsRecent(sc: StatsScope, limit = 30): EventRow[] {
  const ev = scopeWhere(sc, 'e', 'site_id');
  return db
    .prepare(
      `SELECT e.id, e.at, e.type, e.site_id, e.site_slug, e.workspace_id, e.bytes, e.meta, e.actor_id,
        u.name AS actor_name, u.email AS actor_email, u.avatar AS actor_avatar
       FROM events e LEFT JOIN users u ON u.id = e.actor_id WHERE ${ev.sql} ORDER BY e.at DESC, e.id DESC LIMIT ?`,
    )
    .all(...ev.params, limit) as EventRow[];
}

/** Conteo de eventos por categoría entre [from, to). */
export function statsPeriodCounts(sc: StatsScope, from: string, to: string): { create: number; publish: number; config: number; views: number } {
  const ev = scopeWhere(sc, 'e', 'site_id');
  const out = { create: 0, publish: 0, config: 0, views: 0 };
  for (const r of db
    .prepare(`SELECT ${EVENT_KIND_SQL} AS kind, COUNT(*) AS n FROM events e WHERE e.at >= ? AND e.at < ? AND ${ev.sql} GROUP BY kind`)
    .all(from, to, ...ev.params) as { kind: 'create' | 'publish' | 'config'; n: number }[])
    out[r.kind] = Number(r.n);
  const sw = scopeWhere(sc, 's', 'id');
  const v = db
    .prepare(`SELECT COALESCE(SUM(v.n), 0) AS n FROM site_views_hourly v JOIN sites s ON s.id = v.site_id WHERE v.hour >= ? AND v.hour < ? AND ${sw.sql}`)
    .get(from.slice(0, 13), to.slice(0, 13), ...sw.params) as { n: number };
  out.views = Number(v.n);
  return out;
}

/** Relleno único del historial con lo que se puede reconstruir: creación, versiones guardadas, última
 *  actualización y borrados. Marca settings['stats.backfilled'] para no repetirlo. */
export function backfillEvents(): number {
  if (getSetting('stats.backfilled')) return 0;
  let n = 0;
  db.exec('BEGIN');
  try {
    const sites = db
      .prepare('SELECT id, slug, deleted_slug, owner_id, workspace_id, size, created_at, updated_at, deleted_at, deleted_reason FROM sites')
      .all() as { id: number; slug: string; deleted_slug: string | null; owner_id: number; workspace_id: number | null; size: number; created_at: string; updated_at: string; deleted_at: string | null; deleted_reason: string | null }[];
    for (const s of sites) {
      // Solo sitios sin eventos propios (los creados después de instalar ya se registran solos)
      if ((db.prepare('SELECT 1 FROM events WHERE site_id = ? LIMIT 1').get(s.id))) continue;
      const base = { site_id: s.id, site_slug: s.deleted_slug ?? s.slug, workspace_id: s.workspace_id, owner_id: s.owner_id, actor_id: s.owner_id };
      const times: number[] = [Date.parse(s.created_at)];
      insertEvent({ ...base, type: 'create', at: s.created_at });
      n++;
      for (const v of db.prepare('SELECT created_at, size FROM site_versions WHERE site_id = ? ORDER BY n').all(s.id) as { created_at: string; size: number }[]) {
        insertEvent({ ...base, type: 'publish', at: v.created_at });
        times.push(Date.parse(v.created_at));
        n++;
      }
      const up = Date.parse(s.updated_at);
      if (s.updated_at && times.every((t) => Math.abs(up - t) > 120_000) && (!s.deleted_at || s.updated_at < s.deleted_at)) {
        insertEvent({ ...base, type: 'publish', at: s.updated_at, bytes: s.size });
        n++;
      }
      if (s.deleted_at) {
        insertEvent({ ...base, type: s.deleted_reason === 'expired' ? 'expire' : 'delete', at: s.deleted_at, actor_id: s.deleted_reason === 'expired' ? null : s.owner_id });
        n++;
      }
    }
    setSetting('stats.backfilled', now());
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return n;
}

/** Vistas por hora de más de 400 días. */
export function purgeOldStats(): void {
  db.prepare('DELETE FROM site_views_hourly WHERE hour < ?').run(isoAt(-400 * 86400).slice(0, 13));
}
