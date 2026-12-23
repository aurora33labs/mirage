import { scrypt, randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { DATA_DIR, createSession, getSessionUser, deleteSession, getApiTokenAuth, createApiToken } from './db.ts';
import type { User, TokenScope } from './types.ts';
import { Semaphore } from './ratelimit.ts';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

import { PUBLIC_URL } from './config.ts';
export { PUBLIC_URL };
export const IS_HTTPS = PUBLIC_URL.startsWith('https://');
export const SESSION_DAYS = 30;
export const SESSION_COOKIE = 'sid';

// ---------- secret ----------
function loadSecret(): string {
  if (process.env.SECRET) return process.env.SECRET;
  const f = join(DATA_DIR, 'secret');
  if (existsSync(f)) {
    const s = readFileSync(f, 'utf8').trim();
    if (s) return s;
  }
  const s = randomBytes(32).toString('base64url');
  writeFileSync(f, s, { mode: 0o600 });
  return s;
}
export const SECRET = loadSecret();

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

// ---------- passwords ----------
// Máx. 2 scrypt a la vez: un aluvión de logins no debe bloquear las lecturas de disco (mismo pool de libuv).
const scryptSlots = new Semaphore(2);
export const MIN_PASSWORD = 8;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptSlots.run(() => scryptAsync(pw, salt, 64));
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64url');
  const expected = Buffer.from(parts[2], 'base64url');
  const got = await scryptSlots.run(() => scryptAsync(pw, salt, expected.length));
  return got.length === expected.length && timingSafeEqual(got, expected);
}

// ---------- sessions ----------
export function newSession(userId: number): { token: string; maxAge: number } {
  const token = randomBytes(32).toString('base64url');
  const maxAge = SESSION_DAYS * 86400;
  createSession(sha256(token), userId, Date.now() + maxAge * 1000);
  return { token, maxAge };
}

export function sessionCookie(token: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${IS_HTTPS ? '; Secure' : ''}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${IS_HTTPS ? '; Secure' : ''}`;
}

export function endSession(c: Context): void {
  const t = getCookie(c, SESSION_COOKIE);
  if (t) deleteSession(sha256(t));
}

export function sessionUser(c: Context): User | undefined {
  const t = getCookie(c, SESSION_COOKIE);
  return t ? getSessionUser(sha256(t)) : undefined;
}

export function sessionHash(c: Context): string | undefined {
  const t = getCookie(c, SESSION_COOKIE);
  return t ? sha256(t) : undefined;
}

// ---------- api tokens ----------
export function newApiToken(userId: number, name: string, scope: TokenScope = 'full', expiresAt: string | null = null): string {
  const token = 'pd_' + randomBytes(32).toString('base64url');
  createApiToken(userId, name, token.slice(0, 8), sha256(token), scope, expiresAt);
  return token;
}

export type TokenAuth = { user: User; scope: TokenScope };

/** Token del header Authorization: null si no se presentó; undefined si es inválido, caducado o de un usuario desactivado. */
export function bearerAuth(c: Context): TokenAuth | undefined | null {
  const h = c.req.header('authorization');
  if (!h) return null; // no bearer presented
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m) return undefined;
  return getApiTokenAuth(sha256(m[1]));
}

export function bearerUser(c: Context): User | undefined | null {
  const a = bearerAuth(c);
  return a === null ? null : a?.user;
}

/** Con alcance 'publish' la petición actúa como un usuario normal (solo sus propios sitios) aunque el dueño sea admin. */
export function scopedUser(a: TokenAuth): User {
  return a.scope === 'publish' ? { ...a.user, role: 'user' } : a.user;
}

// ---------- CSRF (Origin check) ----------
function allowedOrigins(c: Context): Set<string> {
  const set = new Set<string>([new URL(PUBLIC_URL).origin]);
  const host = c.req.header('host');
  if (host) {
    set.add(`http://${host}`);
    set.add(`https://${host}`);
  }
  try {
    set.add(new URL(c.req.url).origin);
  } catch {}
  return set;
}

export function originOk(c: Context): boolean {
  const origin = c.req.header('origin');
  if (!origin || origin === 'null') return false;
  return allowedOrigins(c).has(origin);
}

// ---------- site password cookie ----------
export function siteCookieName(slug: string): string {
  // "equipo/demo" → site_equipo__demo (un slug nunca lleva "_", así que no choca con uno personal)
  return `site_${slug.replace('/', '__')}`;
}

export function siteCookieValue(slug: string, passHash: string): string {
  return createHmac('sha256', SECRET).update(`${slug}\n${passHash}`).digest('base64url');
}

export function siteCookieValid(c: Context, slug: string, passHash: string | null): boolean {
  if (!passHash) return false;
  const v = getCookie(c, siteCookieName(slug));
  if (!v) return false;
  const a = Buffer.from(v);
  const b = Buffer.from(siteCookieValue(slug, passHash));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function siteCookieHeader(slug: string, passHash: string): string {
  const v = siteCookieValue(slug, passHash);
  // SameSite=None a propósito: el sitio corre en sandbox (origen opaco) y sus CSS/imágenes cuentan como cross-site;
  // con Lax/Strict la cookie no viajaría y un sitio con contraseña cargaría sin estilos.
  const flags = IS_HTTPS ? 'Secure; SameSite=None' : 'SameSite=Lax';
  return `${siteCookieName(slug)}=${v}; Path=/s/${slug}/; HttpOnly; ${flags}; Max-Age=${7 * 86400}`;
}
