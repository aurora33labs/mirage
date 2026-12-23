import type { Params } from './i18n/index.ts';
import { unzipSync } from 'fflate';
import { mkdir, writeFile, rename, rm, stat, rmdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import {
  SITES_DIR,
  TMP_DIR,
  VERSIONS_DIR,
  TRASH_DIR,
  getSiteRow,
  getVersion,
  listVersions,
  maxVersionN,
  insertVersion,
  deleteVersion,
  updateSiteContent,
} from './db.ts';
import { MAX_UPLOAD_MB, MAX_VERSIONS } from './config.ts';
import { extractMarkdownTitle } from './markdown.ts';

export { MAX_UPLOAD_MB };
export const MAX_UNCOMPRESSED = MAX_UPLOAD_MB * 3 * 1024 * 1024;
export const MAX_FILES = 5000;

/** Error esperado (4xx). `message` es una clave i18n ("err.*") que se traduce al responder
 *  (t() devuelve la clave tal cual si no existe, así que un texto literal también funciona). */
export class DeployError extends Error {
  status: number;
  params?: Params;
  constructor(key: string, paramsOrStatus?: Params | number, status?: number) {
    super(key);
    if (typeof paramsOrStatus === 'number') this.status = paramsOrStatus;
    else {
      this.params = paramsOrStatus;
      this.status = status ?? 400;
    }
  }
}

export type DeployResult = { size: number; files: number; title?: string };

const rand = () => randomBytes(8).toString('hex');

function isZip(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function looksHtml(buf: Buffer): boolean {
  const head = buf.subarray(0, 2048).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  if (!head) return false;
  return head.startsWith('<') || head.includes('<html') || head.includes('<!doctype html');
}

/** Normaliza una ruta de entrada zip. Devuelve null si debe ignorarse; lanza si es maliciosa. */
export function normalizeEntry(raw: string): string | null {
  if (raw.includes('\0')) throw new DeployError('err.pathNul');
  let p = raw.replace(/\\/g, '/');
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) throw new DeployError('err.pathAbsolute', { path: raw });
  if (p.endsWith('/')) return null; // directorio
  const segs: string[] = [];
  for (const s of p.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') throw new DeployError('err.pathDotDot', { path: raw });
    segs.push(s);
  }
  if (!segs.length) return null;
  if (segs[0] === '__MACOSX') return null;
  const base = segs[segs.length - 1];
  if (base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._')) return null;
  return segs.join('/');
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

function listingHtml(paths: string[]): string {
  const items = paths
    .sort()
    .map((p) => `<li><a href="${escHtml(p.split('/').map(encodeURIComponent).join('/'))}">${escHtml(p)}</a></li>`)
    .join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Índice</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 16px}a{color:#2563eb}</style></head>
<body><h1>Índice</h1><ul>
${items}
</ul></body></html>`;
}

/** Portada markdown en la raíz (index.md, README.md en cualquier capitalización). */
export function rootMarkdownIndex(paths: Iterable<string>): string | undefined {
  const list = [...paths];
  return list.find((p) => p === 'index.md') ?? list.find((p) => /^readme\.md$/i.test(p)) ?? list.find((p) => /^index\.md$/i.test(p));
}

function siteTitle(files: Map<string, Uint8Array>): string | undefined {
  const html = files.get('index.html');
  if (html) return extractTitle(html);
  const md = rootMarkdownIndex(files.keys());
  if (md) return extractMarkdownTitle(Buffer.from(files.get(md)!.subarray(0, 65536)).toString('utf8'));
  return undefined;
}

function extractTitle(buf: Uint8Array | undefined): string | undefined {
  if (!buf) return undefined;
  const s = Buffer.from(buf.subarray(0, 65536)).toString('utf8');
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s);
  if (!m) return undefined;
  const t = m[1]
    .replace(/\s+/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
  return t ? t.slice(0, 200) : undefined;
}

/** Convierte el cuerpo subido en un mapa ruta → contenido, ya validado y normalizado. */
export function buildFileMap(body: Buffer, contentType: string, filename?: string): Map<string, Uint8Array> {
  const ct = (contentType || '').toLowerCase();
  const mdName = !!filename && /\.(md|markdown)$/i.test(filename);
  const files = new Map<string, Uint8Array>();

  if (isZip(body)) {
    let total = 0;
    let count = 0;
    let raw: Record<string, Uint8Array>;
    try {
      raw = unzipSync(new Uint8Array(body.buffer, body.byteOffset, body.byteLength), {
        filter: (f) => {
          const norm = normalizeEntry(f.name); // lanza en rutas maliciosas
          if (norm === null) return false;
          count++;
          total += f.originalSize;
          if (count > MAX_FILES) throw new DeployError('err.tooManyFiles', { max: MAX_FILES }, 413);
          if (total > MAX_UNCOMPRESSED)
            throw new DeployError('err.unzippedTooLarge', { mb: MAX_UPLOAD_MB * 3 }, 413);
          return true;
        },
      });
    } catch (e) {
      if (e instanceof DeployError) throw e;
      throw new DeployError('err.invalidZip', { detail: (e as Error).message });
    }
    let real = 0;
    for (const [name, data] of Object.entries(raw)) {
      const norm = normalizeEntry(name);
      if (norm === null) continue;
      real += data.byteLength;
      if (real > MAX_UNCOMPRESSED) throw new DeployError('err.unzippedTooLarge', { mb: MAX_UPLOAD_MB * 3 }, 413);
      if (files.has(norm)) throw new DeployError('err.duplicatePathZip', { path: norm });
      files.set(norm, data);
    }
    if (!files.size) throw new DeployError('err.zipEmpty');
    return finalizeFiles(files);
  }
  if (!body.length) throw new DeployError('err.emptyBody');
  const data = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  const isMdType = ct.includes('text/markdown') || ct.includes('text/x-markdown');
  if (isMdType || (mdName && !ct.includes('text/html'))) {
    files.set('index.md', data);
    return files;
  }
  if (ct.includes('text/html') || looksHtml(body)) {
    files.set('index.html', data);
    return files;
  }
  throw new DeployError(
    'err.unsupportedFormat',
    415,
  );
}

/** Igual que buildFileMap pero a partir de una lista ruta → contenido (MCP remoto). */
export function buildFileMapFromEntries(entries: Iterable<[string, Uint8Array]>): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const [name, data] of entries) {
    const norm = normalizeEntry(name);
    if (norm === null) continue;
    total += data.byteLength;
    if (files.size >= MAX_FILES) throw new DeployError('err.tooManyFiles', { max: MAX_FILES }, 413);
    if (total > MAX_UPLOAD_MB * 1024 * 1024) throw new DeployError('err.contentTooLarge', { mb: MAX_UPLOAD_MB }, 413);
    if (files.has(norm)) throw new DeployError('err.duplicatePath', { path: norm });
    files.set(norm, data);
  }
  if (!files.size) throw new DeployError('err.noFiles');
  return finalizeFiles(files);
}

/** Aplana la carpeta raíz única, valida conflictos y garantiza index.html. */
function finalizeFiles(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  // Aplanar carpeta raíz única (repetidamente: carpeta/carpeta/…)
  let paths = [...files.keys()];
  for (;;) {
    if (!paths.every((p) => p.includes('/'))) break;
    const first = paths[0].split('/')[0];
    if (!paths.every((p) => p.split('/')[0] === first)) break;
    const next = new Map<string, Uint8Array>();
    for (const [p, d] of files) next.set(p.slice(first.length + 1), d);
    files.clear();
    for (const [p, d] of next) files.set(p, d);
    paths = [...files.keys()];
  }

  // Conflictos archivo vs directorio ("a" y "a/b")
  const dirs = new Set<string>();
  for (const p of paths) {
    const segs = p.split('/');
    for (let i = 1; i < segs.length; i++) dirs.add(segs.slice(0, i).join('/'));
  }
  for (const p of paths) if (dirs.has(p)) throw new DeployError('err.pathConflict', { path: p });

  // Un único .md suelto → portada markdown
  if (files.size === 1 && /\.(md|markdown)$/i.test(paths[0]) && !paths[0].includes('/') && paths[0] !== 'index.md') {
    const d = files.get(paths[0])!;
    files.clear();
    files.set('index.md', d);
    return files;
  }

  // index.html (si no hay, pero hay index.md / README.md en la raíz, esa es la portada: no se genera listado)
  if (!files.has('index.html') && !rootMarkdownIndex(paths)) {
    const isHtml = (p: string) => /\.html?$/i.test(p);
    const rootHtml = paths.filter((p) => !p.includes('/') && isHtml(p));
    if (rootHtml.length === 1) {
      const d = files.get(rootHtml[0])!;
      files.delete(rootHtml[0]);
      files.set('index.html', d);
    } else if (rootHtml.length > 1) {
      files.set('index.html', new TextEncoder().encode(listingHtml(rootHtml)));
    } else {
      const anyHtml = paths.filter(isHtml);
      files.set('index.html', new TextEncoder().encode(listingHtml(anyHtml.length ? anyHtml : paths)));
    }
  }
  return files;
}

// Un deploy a la vez por slug
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  locks.set(key, tail);
  tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return run;
}

export type DeployOptions = {
  /** Guardar el contenido actual como versión (por defecto true si la fila del sitio existe). */
  keepVersion?: boolean;
  /** Se ejecuta dentro del lock tras el swap (actualizar la fila sin carreras con otro deploy). */
  commit?: (res: DeployResult) => void;
};

const versionDir = (slug: string, n: number) => join(VERSIONS_DIR, slug, String(n));

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

/** Borra versiones (filas y carpetas) por encima de MAX_VERSIONS. Llamar dentro del lock. */
async function pruneVersions(slug: string, siteId: number, keep = MAX_VERSIONS): Promise<void> {
  const all = listVersions(siteId); // más reciente primero
  for (const v of all.slice(keep)) {
    deleteVersion(siteId, v.n);
    await rm(versionDir(slug, v.n), { recursive: true, force: true }).catch(() => {});
  }
}

/** Mueve sites/<slug> a versions/<slug>/<n>; devuelve n o null si no había contenido. Llamar dentro del lock. */
async function stashCurrent(slug: string, siteId: number): Promise<number | null> {
  const target = join(SITES_DIR, slug);
  if (!(await exists(target))) return null;
  const n = maxVersionN(siteId) + 1;
  const dest = versionDir(slug, n);
  await mkdir(join(VERSIONS_DIR, slug), { recursive: true });
  await rm(dest, { recursive: true, force: true }); // restos sin fila
  await rename(target, dest);
  return n;
}

/** Escribe el sitio. Acepta el cuerpo crudo o un mapa ya preparado con buildFileMap(). */
export async function deploySite(
  slug: string,
  input: Buffer | Map<string, Uint8Array>,
  contentType = '',
  opts: DeployOptions = {},
): Promise<DeployResult> {
  const files = input instanceof Map ? input : buildFileMap(input, contentType);
  const title = siteTitle(files);
  return withLock(slug, async () => {
    const work = join(TMP_DIR, rand());
    await mkdir(work, { recursive: true });
    let size = 0;
    try {
      const made = new Set<string>();
      for (const [p, data] of files) {
        const dest = join(work, p);
        if (!dest.startsWith(work + '/')) throw new DeployError('err.invalidPath', { path: p });
        const d = dirname(dest);
        if (!made.has(d)) {
          await mkdir(d, { recursive: true });
          made.add(d);
        }
        await writeFile(dest, data);
        size += data.byteLength;
      }
      const target = join(SITES_DIR, slug);
      const row = getSiteRow(slug); // se lee dentro del lock: size/files son los del contenido actual
      const versioned = MAX_VERSIONS > 0 && !!row && opts.keepVersion !== false;

      await mkdir(dirname(target), { recursive: true }); // sites/<ws>/ para sitios de workspace
      if (versioned) {
        const n = await stashCurrent(slug, row.id);
        try {
          await rename(work, target);
        } catch (e) {
          if (n !== null) await rename(versionDir(slug, n), target).catch(() => {});
          throw e;
        }
        if (n !== null) {
          insertVersion(row.id, n, row.size, row.files);
          await pruneVersions(slug, row.id);
        }
      } else {
        let old: string | null = null;
        if (await exists(target)) {
          old = join(TMP_DIR, `old-${rand()}`);
          await rename(target, old);
        }
        try {
          await rename(work, target);
        } catch (e) {
          if (old) await rename(old, target).catch(() => {});
          throw e;
        }
        if (old) await rm(old, { recursive: true, force: true });
        if (row && MAX_VERSIONS === 0) await pruneVersions(slug, row.id, 0);
      }
    } catch (e) {
      await rm(work, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    const res = { size, files: files.size, title };
    opts.commit?.(res);
    return res;
  });
}

/** Restaura la versión n: el contenido actual pasa a ser una versión nueva y n pasa a ser el actual. */
export async function rollbackSite(slug: string, n: number): Promise<void> {
  await withLock(slug, async () => {
    const row = getSiteRow(slug);
    if (!row) throw new DeployError('err.siteNotFound', 404);
    const ver = getVersion(row.id, n);
    if (!ver) throw new DeployError('err.versionNotFound', 404);
    const src = versionDir(slug, n);
    if (!(await exists(src))) {
      deleteVersion(row.id, n);
      throw new DeployError('err.versionGone', 410);
    }
    const target = join(SITES_DIR, slug);
    const stashed = await stashCurrent(slug, row.id);
    try {
      await rename(src, target);
    } catch (e) {
      if (stashed !== null) await rename(versionDir(slug, stashed), target).catch(() => {});
      throw e;
    }
    if (stashed !== null) insertVersion(row.id, stashed, row.size, row.files);
    deleteVersion(row.id, n);
    updateSiteContent(slug, ver.size, ver.files);
    await pruneVersions(slug, row.id);
  });
}

// ---------- papelera (archivos) ----------
// trash/<id>/current = contenido; trash/<id>/versions = versiones (mismos nombres <n> que en versions/<slug>/).
export const trashDir = (id: number) => join(TRASH_DIR, String(id));

/** Mueve `from` a `to` si existe. true si se movió. */
async function moveIfExists(from: string, to: string): Promise<boolean> {
  try {
    await rename(from, to);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

/** Aparta y borra una carpeta (si existe). */
async function discard(dir: string): Promise<void> {
  const old = join(TMP_DIR, `old-${rand()}`);
  if (await moveIfExists(dir, old)) await rm(old, { recursive: true, force: true });
}

/** Mueve archivos y versiones del sitio a la papelera y, dentro del mismo lock, ejecuta `commit`
 *  (actualizar la fila). Si `commit` falla, los archivos vuelven a su sitio. */
export async function moveSiteToTrash(slug: string, id: number, commit: () => void): Promise<void> {
  await withLock(slug, async () => {
    const dest = trashDir(id);
    await discard(dest); // restos de un intento anterior
    await mkdir(dest, { recursive: true });
    const movedCur = await moveIfExists(join(SITES_DIR, slug), join(dest, 'current'));
    let movedVer = false;
    try {
      movedVer = await moveIfExists(join(VERSIONS_DIR, slug), join(dest, 'versions'));
      commit();
    } catch (e) {
      if (movedVer) await rename(join(dest, 'versions'), join(VERSIONS_DIR, slug)).catch(() => {});
      if (movedCur) await rename(join(dest, 'current'), join(SITES_DIR, slug)).catch(() => {});
      throw e;
    }
  });
}

/** Devuelve los archivos de la papelera a `slug` y ejecuta `commit` dentro del lock (si falla, se revierte). */
export async function moveSiteFromTrash(id: number, slug: string, commit: () => void): Promise<void> {
  await withLock(slug, async () => {
    const src = trashDir(id);
    // Restos sin fila con ese slug (no debería haberlos: el slug estaba libre)
    await discard(join(SITES_DIR, slug));
    await discard(join(VERSIONS_DIR, slug));
    await mkdir(dirname(join(SITES_DIR, slug)), { recursive: true });
    await mkdir(dirname(join(VERSIONS_DIR, slug)), { recursive: true });
    const movedCur = await moveIfExists(join(src, 'current'), join(SITES_DIR, slug));
    let movedVer = false;
    try {
      movedVer = await moveIfExists(join(src, 'versions'), join(VERSIONS_DIR, slug));
      commit();
    } catch (e) {
      if (movedVer) await rename(join(VERSIONS_DIR, slug), join(src, 'versions')).catch(() => {});
      if (movedCur) await rename(join(SITES_DIR, slug), join(src, 'current')).catch(() => {});
      throw e;
    }
    await rm(src, { recursive: true, force: true }).catch(() => {});
  });
}

/** Borra definitivamente los archivos de un sitio en la papelera. */
export async function removeTrashFiles(id: number): Promise<void> {
  await discard(trashDir(id));
}

/** Carpeta con el contenido actual (n = undefined) o la versión n de un sitio. */
export const contentDir = (slug: string, n?: number) => (n === undefined ? join(SITES_DIR, slug) : versionDir(slug, n));

/** Borra los archivos del sitio y todas sus versiones. */
export async function removeSiteFiles(slug: string): Promise<void> {
  await withLock(slug, async () => {
    for (const dir of [join(SITES_DIR, slug), join(VERSIONS_DIR, slug)]) {
      const old = join(TMP_DIR, `old-${rand()}`);
      try {
        await rename(dir, old);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw e;
      }
      await rm(old, { recursive: true, force: true });
    }
  });
}

/** Renombra las carpetas de un sitio (contenido y versiones). `commit` corre dentro del lock tras mover. */
export async function renameSiteFiles(old: string, slug: string, commit: () => void): Promise<void> {
  await withLock(old, () =>
    withLock(slug, async () => {
      const from = join(SITES_DIR, old);
      const to = join(SITES_DIR, slug);
      if (await exists(to)) throw new DeployError('err.slugTaken', 409);
      await mkdir(dirname(to), { recursive: true }); // mover a un workspace: sites/<ws>/
      if (await exists(from)) await rename(from, to);
      const vFrom = join(VERSIONS_DIR, old);
      const vTo = join(VERSIONS_DIR, slug);
      try {
        if (await exists(vFrom)) {
          await rm(vTo, { recursive: true, force: true });
          await mkdir(dirname(vTo), { recursive: true });
          await rename(vFrom, vTo);
        }
        commit();
      } catch (e) {
        // deshacer
        if (await exists(vTo)) await rename(vTo, vFrom).catch(() => {});
        if (await exists(to)) await rename(to, from).catch(() => {});
        throw e;
      }
    }),
  );
}

/** Toma los locks de varios sitios (en orden, para no bloquearse con otro que tome los mismos). */
function withLocks<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
  const sorted = [...new Set(keys)].sort();
  const step = (i: number): Promise<T> => (i >= sorted.length ? fn() : withLock(sorted[i], () => step(i + 1)));
  return step(0);
}

/** Renombra las carpetas de un workspace (sites/<old> y versions/<old>) con los locks de todos sus sitios tomados.
 *  `commit` (actualizar las filas) corre dentro; si falla, las carpetas vuelven. */
export async function renameWorkspaceFiles(old: string, slug: string, siteSlugs: string[], commit: () => void): Promise<void> {
  await withLocks(siteSlugs, async () => {
    const moved: [string, string][] = [];
    try {
      for (const base of [SITES_DIR, VERSIONS_DIR]) {
        const from = join(base, old);
        const to = join(base, slug);
        if (await exists(to)) throw new DeployError('err.workspaceSlugTaken', 409);
        if (await moveIfExists(from, to)) moved.push([from, to]);
      }
      commit();
    } catch (e) {
      for (const [from, to] of moved.reverse()) await rename(to, from).catch(() => {});
      throw e;
    }
  });
}

/** Quita las carpetas (ya vacías) de un workspace borrado. */
export async function removeWorkspaceDirs(slug: string): Promise<void> {
  for (const base of [SITES_DIR, VERSIONS_DIR]) await rmdir(join(base, slug)).catch(() => {});
}
