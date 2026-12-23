import { stat, open, readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { join, resolve, sep, extname, basename, dirname } from 'node:path';
import type { Context } from 'hono';
import { SITES_DIR, getSiteRow, isExpired, countSiteView, effectiveSandbox, redirectTarget, getWorkspaceBySlug } from './db.ts';
import { verifyPassword, siteCookieValid, siteCookieHeader } from './auth.ts';
import { renderMarkdown, extractMarkdownTitle } from './markdown.ts';
import { sitePasswordPage, notFoundPage, gonePage } from './views/index.ts';
import { getCookie } from 'hono/cookie';
import { negotiate, isLocale, DEFAULT_LOCALE } from './i18n/index.ts';
import type { Locale } from './i18n/index.ts';
import type { SiteRow } from './types.ts';
import { clientIp, sitePassword } from './ratelimit.ts';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.vtt': 'text/vtt; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

export function mimeFor(p: string): string {
  return MIME[extname(p).toLowerCase()] || 'application/octet-stream';
}

// Sin allow-same-origin: el contenido corre con origen opaco (sin cookies del panel ni service workers).
// form-action 'self': un sitio no puede mandar formularios a otro dominio (phishing con nuestra URL).
const SANDBOX_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-presentation; form-action 'self'";
// no-referrer-when-downgrade a propósito: en sandbox el documento tiene origen opaco y TODA petición cuenta como
// cross-origin; con strict-origin-* el Referer perdería la ruta y refererRedirect (rutas absolutas /style.css) fallaría.
const REFERRER_POLICY = 'no-referrer-when-downgrade';

function baseHeaders(site: SiteRow | null): Record<string, string> {
  const h: Record<string, string> = {
    'X-Robots-Tag': 'noindex',
    'Referrer-Policy': REFERRER_POLICY,
    'X-Content-Type-Options': 'nosniff',
  };
  if (!site || effectiveSandbox(site)) h['Content-Security-Policy'] = SANDBOX_CSP;
  return h;
}

function wantsHtml(c: Context, rel: string): boolean {
  const dest = c.req.header('sec-fetch-dest');
  if (dest === 'document' || dest === 'iframe' || dest === 'frame') return true;
  if (dest && dest !== 'empty') return false;
  if (rel === '' || rel.endsWith('/') || /\.html?$/i.test(rel)) return true;
  return (c.req.header('accept') || '').includes('text/html');
}

/** Idioma de las páginas públicas (contraseña, 404, 410): el ya resuelto por el panel si existe,
 *  si no cookie `lang` > Accept-Language > DEFAULT_LOCALE. */
export function publicLocale(c?: Context): Locale {
  if (!c) return DEFAULT_LOCALE;
  const set = c.get('locale');
  if (isLocale(set)) return set;
  const ck = getCookie(c, 'lang');
  return (isLocale(ck) ? ck : null) ?? negotiate(c.req.header('accept-language')) ?? DEFAULT_LOCALE;
}
const langHeaders = (l: Locale) => ({ 'Content-Language': l, Vary: 'Accept-Language, Cookie' });

function gone(c: Context): Response {
  const l = publicLocale(c);
  return new Response(gonePage(l), {
    status: 410,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store', ...langHeaders(l) },
  });
}

/** Navegación de documento (para el contador de vistas). Las vistas previas en iframe no cuentan. */
function isNavigation(c: Context): boolean {
  if (c.req.method !== 'GET') return false;
  const dest = c.req.header('sec-fetch-dest');
  if (dest !== undefined) return dest === 'document';
  return (c.req.header('accept') || '').includes('text/html');
}

const isMd = (p: string) => /\.(md|markdown)$/i.test(p);
const MAX_MD_RENDER = 5 * 1024 * 1024;

/** Sirve un .md renderizado como HTML (o en texto plano con ?raw). */
async function sendMarkdown(c: Context, site: SiteRow, file: string, size: number, mtime: Date, raw: boolean, status = 200): Promise<Response> {
  if (raw || size > MAX_MD_RENDER) {
    const r = await sendFile(c, site, file, size, mtime, status);
    r.headers.set('Content-Type', 'text/plain; charset=utf-8');
    return r;
  }
  const etag = `W/"md-${size.toString(16)}-${Math.floor(mtime.getTime()).toString(16)}"`;
  const headers: Record<string, string> = {
    ...baseHeaders(site),
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    ETag: etag,
    'Last-Modified': mtime.toUTCString(),
  };
  if (status === 200) {
    const inm = c.req.header('if-none-match');
    if (inm && inm.split(',').some((t) => t.trim() === etag || t.trim() === '*')) return new Response(null, { status: 304, headers });
  }
  const src = await readFile(file, 'utf8');
  const name = basename(file);
  const html = renderMarkdown(src, {
    title: extractMarkdownTitle(src) || (/^(index|readme)\.md$/i.test(name) ? site.title || site.slug : name),
    filename: name,
    rawHref: `${encodeURIComponent(name)}?raw`,
  });
  const body = Buffer.from(html, 'utf8');
  headers['Content-Length'] = String(body.length);
  return new Response(c.req.method === 'HEAD' ? null : body, { status, headers });
}

/** Primer archivo existente de la lista (dentro de dir). */
async function firstFile(dir: string, names: string[]) {
  for (const n of names) {
    const p = join(dir, n);
    const st = await statSafe(p);
    if (st && st.isFile()) return { file: p, st };
  }
  return null;
}
const INDEX_NAMES = ['index.html', 'index.md', 'README.md', 'readme.md', 'Readme.md', 'INDEX.md'];

function notFound(c?: Context): Response {
  const l = publicLocale(c);
  return new Response(notFoundPage(l), {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-cache', ...langHeaders(l) },
  });
}

/** Decodifica el resto de la ruta; null si es inválida. */
function decodeRel(raw: string): string | null {
  try {
    const out = raw
      .split('/')
      .map((s) => decodeURIComponent(s))
      .join('/');
    if (out.includes('\0') || out.includes('\\')) return null;
    return out;
  } catch {
    return null;
  }
}

async function statSafe(p: string) {
  try {
    return await stat(p);
  } catch {
    return null;
  }
}

function parseRange(h: string, size: number): { start: number; end: number } | 'invalid' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m) return null; // multi-range u otro formato: ignorar y enviar todo
  let start: number;
  let end: number;
  if (m[1] === '' && m[2] === '') return 'invalid';
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

async function sendFile(c: Context, site: SiteRow, file: string, size: number, mtime: Date, status = 200): Promise<Response> {
  const headers: Record<string, string> = {
    ...baseHeaders(site),
    'Content-Type': mimeFor(file),
    'Cache-Control': 'no-cache',
    'Accept-Ranges': 'bytes',
  };
  const etag = `W/"${size.toString(16)}-${Math.floor(mtime.getTime()).toString(16)}"`;
  headers['ETag'] = etag;
  headers['Last-Modified'] = mtime.toUTCString();

  if (status === 200) {
    const inm = c.req.header('if-none-match');
    const ims = c.req.header('if-modified-since');
    const notModified = inm
      ? inm.split(',').some((t) => t.trim() === etag || t.trim() === '*')
      : ims
        ? Math.floor(mtime.getTime() / 1000) <= Math.floor(new Date(ims).getTime() / 1000)
        : false;
    if (notModified) return new Response(null, { status: 304, headers });
  }

  const isHead = c.req.method === 'HEAD';
  const rangeH = status === 200 ? c.req.header('range') : undefined;
  if (rangeH) {
    const r = parseRange(rangeH, size);
    if (r === 'invalid') {
      headers['Content-Range'] = `bytes */${size}`;
      return new Response(null, { status: 416, headers });
    }
    if (r) {
      headers['Content-Range'] = `bytes ${r.start}-${r.end}/${size}`;
      headers['Content-Length'] = String(r.end - r.start + 1);
      const body = isHead
        ? null
        : (Readable.toWeb(createReadStream(file, { start: r.start, end: r.end })) as unknown as ReadableStream);
      return new Response(body, { status: 206, headers });
    }
  }

  headers['Content-Length'] = String(size);
  if (isHead || size === 0) return new Response(isHead ? null : '', { status, headers });
  // Archivos pequeños: leer de una vez; grandes: stream
  if (size < 256 * 1024) {
    const fh = await open(file, 'r');
    try {
      const buf = Buffer.alloc(size);
      await fh.read(buf, 0, size, 0);
      return new Response(buf, { status, headers });
    } finally {
      await fh.close();
    }
  }
  const body = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream;
  return new Response(body, { status, headers });
}

function passwordPage(c: Context, site: SiteRow, error: boolean | 'tooMany', status = 401): Response {
  const l = publicLocale(c);
  return new Response(sitePasswordPage({ slug: site.slug, title: site.title || site.slug, error, locale: l }), {
    status,
    headers: {
      ...langHeaders(l),
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': REFERRER_POLICY,
    },
  });
}

/** Maneja todo lo que cuelga de /s/* (GET, HEAD, POST __auth). */
export async function handleSite(c: Context): Promise<Response> {
  const url = new URL(c.req.url);
  const m = /^\/s\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (!m) return notFound(c);
  const top = m[1];
  let rest = m[2]; // undefined o "/..."
  const method = c.req.method;
  // "/s/equipo%2Fdemo/" (slug codificado entero) → "/s/equipo/demo/"
  if (/^[a-z0-9-]+%2f[a-z0-9-]+$/i.test(top) && (method === 'GET' || method === 'HEAD'))
    return new Response(null, { status: 301, headers: { Location: `/s/${top.replace(/%2f/i, '/')}${rest ?? '/'}${url.search}` } });
  if (!SLUG_RE.test(top)) return notFound(c);
  // Primer segmento = workspace → el segundo es el sitio ("equipo/demo"). Los slugs personales y de workspace
  // comparten este primer segmento (nunca coinciden), así que no hay ambigüedad.
  let slug = top;
  const ws = getWorkspaceBySlug(top);
  if (ws) {
    const n = rest ? /^\/([^/]+)(\/.*)?$/.exec(rest) : null;
    if (!n || !SLUG_RE.test(n[1])) return notFound(c);
    slug = `${top}/${n[1]}`;
    rest = n[2];
  }

  if (rest === undefined) {
    if (method !== 'GET' && method !== 'HEAD') return notFound(c);
    return new Response(null, { status: 301, headers: { Location: `/s/${slug}/${url.search}` } });
  }

  const site = getSiteRow(slug);
  if (!site) {
    // Slug anterior de un sitio renombrado → 301 al nuevo, conservando la ruta
    if (method !== 'GET' && method !== 'HEAD') return notFound(c);
    let to = redirectTarget(slug);
    let tail = rest;
    if (!to && !ws) {
      // Workspace renombrado (o sitio movido): "/s/viejo/demo/..." → redirección guardada como "viejo/demo"
      const n = /^\/([^/]+)(\/.*)?$/.exec(rest);
      if (n && SLUG_RE.test(n[1])) {
        to = redirectTarget(`${top}/${n[1]}`);
        tail = n[2] ?? '/';
      }
    }
    if (to) return new Response(null, { status: 301, headers: { Location: `/s/${to}${tail}${url.search}`, 'Cache-Control': 'no-cache' } });
    return notFound(c);
  }
  if (isExpired(site)) return gone(c); // incluye /__auth

  // Formulario de contraseña
  if (rest === '/__auth') {
    if (method !== 'POST') return new Response(null, { status: 303, headers: { Location: `/s/${slug}/` } });
    if (site.visibility !== 'password' || !site.pass_hash)
      return new Response(null, { status: 303, headers: { Location: `/s/${slug}/` } });
    let pw = '';
    try {
      const form = await c.req.parseBody();
      pw = typeof form.password === 'string' ? form.password : '';
    } catch {}
    const key = `${clientIp(c)}|${slug}`;
    if (sitePassword.blocked(key)) return passwordPage(c, site, 'tooMany', 429);
    if (!(await verifyPassword(pw, site.pass_hash))) {
      sitePassword.fail(key);
      return passwordPage(c, site, true);
    }
    sitePassword.reset(key);
    return new Response(null, {
      status: 303,
      headers: { Location: `/s/${slug}/`, 'Set-Cookie': siteCookieHeader(slug, site.pass_hash), 'Cache-Control': 'no-store' },
    });
  }

  if (method !== 'GET' && method !== 'HEAD') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  // Ningún sitio puede registrar un service worker: sobreviviría a reactivar el sandbox y vive en el origen del panel.
  if (c.req.header('service-worker') === 'script') return new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });

  const relRaw = rest.slice(1);
  const rel = decodeRel(relRaw);
  if (rel === null) return notFound(c);

  if (site.visibility === 'password' && !siteCookieValid(c, slug, site.pass_hash)) {
    if (wantsHtml(c, rel)) return passwordPage(c, site, false);
    return new Response('Unauthorized', {
      status: 401,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
    });
  }

  const root = resolve(SITES_DIR, slug);
  const target = resolve(root, rel);
  if (target !== root && !target.startsWith(root + sep)) return notFound(c);

  let st = await statSafe(target);
  let file = target;
  if (st && st.isDirectory()) {
    if (!url.pathname.endsWith('/'))
      return new Response(null, { status: 301, headers: { Location: `${url.pathname}/${url.search}` } });
    const idx = await firstFile(target, INDEX_NAMES);
    file = idx?.file ?? join(target, 'index.html');
    st = idx?.st ?? null;
  } else if (!st && rel && !rel.endsWith('/') && !extname(rel)) {
    // URLs "limpias": /about → about.html → about.md
    const clean = await firstFile(dirname(target), [`${basename(target)}.html`, `${basename(target)}.md`]);
    if (clean) {
      file = clean.file;
      st = clean.st;
    }
  }
  if (st && st.isFile()) {
    const raw = url.searchParams.has('raw');
    let res: Response;
    let doc: boolean;
    if (isMd(file)) {
      res = await sendMarkdown(c, site, file, st.size, st.mtime, raw);
      doc = !raw;
    } else {
      res = await sendFile(c, site, file, st.size, st.mtime);
      doc = mimeFor(file).startsWith('text/html');
    }
    if (doc && (res.status === 200 || res.status === 304) && isNavigation(c)) {
      try {
        countSiteView(site.id);
      } catch (e) {
        console.error('[vistas]', e);
      }
    }
    return res;
  }

  // 404 del propio sitio si existe
  const custom = join(root, '404.html');
  const cst = await statSafe(custom);
  if (cst && cst.isFile()) return sendFile(c, site, custom, cst.size, cst.mtime, 404);
  const customMd = join(root, '404.md');
  const mst = await statSafe(customMd);
  if (mst && mst.isFile()) return sendMarkdown(c, site, customMd, mst.size, mst.mtime, false, 404);
  return notFound(c);
}

/** Fallback para rutas absolutas pedidas desde un sitio: usa el Referer. */
export function refererRedirect(c: Context): Response | null {
  const ref = c.req.header('referer');
  if (!ref) return null;
  let refPath: string;
  try {
    refPath = new URL(ref).pathname;
  } catch {
    return null;
  }
  const m = /^\/s\/([a-z0-9][a-z0-9-]{0,62})\/(?:([a-z0-9][a-z0-9-]{0,62})\/)?/.exec(refPath);
  if (!m) return null;
  const base = m[2] && getWorkspaceBySlug(m[1]) ? `${m[1]}/${m[2]}` : m[1];
  const url = new URL(c.req.url);
  return new Response(null, {
    status: 302,
    headers: { Location: `/s/${base}${url.pathname}${url.search}`, 'Cache-Control': 'no-cache' },
  });
}

export function notFoundResponse(c?: Context): Response {
  return notFound(c);
}
