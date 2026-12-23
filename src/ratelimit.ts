// Límites en memoria (una sola instancia): intentos fallidos de contraseña y concurrencia de scrypt.
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

/** IP del cliente. Con TRUST_PROXY=1 (detrás de Caddy/nginx/Railway) se usa el primer X-Forwarded-For. */
export const TRUST_PROXY = /^(1|true|yes|on)$/i.test(process.env.TRUST_PROXY || '');
export function clientIp(c: Context): string {
  if (TRUST_PROXY) {
    const xff = c.req.header('x-forwarded-for');
    const first = xff?.split(',')[0]?.trim();
    if (first) return first;
  }
  try {
    return getConnInfo(c).remote.address || 'unknown';
  } catch {
    return 'unknown';
  }
}

type Bucket = { n: number; reset: number };

/** Cuenta fallos por clave dentro de una ventana fija. `blocked` no consume intentos. */
export class FailureLimiter {
  private buckets = new Map<string, Bucket>();
  private max: number;
  private windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
    setInterval(() => this.prune(), 60_000).unref();
  }
  /** Segundos que faltan si la clave está bloqueada; 0 si no. */
  blocked(key: string): number {
    const b = this.buckets.get(key);
    if (!b || b.reset <= Date.now()) return 0;
    return b.n >= this.max ? Math.ceil((b.reset - Date.now()) / 1000) : 0;
  }
  fail(key: string): void {
    const t = Date.now();
    const b = this.buckets.get(key);
    if (!b || b.reset <= t) this.buckets.set(key, { n: 1, reset: t + this.windowMs });
    else b.n++;
  }
  reset(key: string): void {
    this.buckets.delete(key);
  }
  private prune(): void {
    const t = Date.now();
    for (const [k, b] of this.buckets) if (b.reset <= t) this.buckets.delete(k);
  }
}

const WINDOW = 15 * 60_000;
/** Login: por IP y por cuenta (email). */
export const loginByIp = new FailureLimiter(10, WINDOW);
export const loginByAccount = new FailureLimiter(5, WINDOW);
/** Enlaces de invitación / restablecer con token inválido: por IP (frena probar tokens al azar). */
export const linkByIp = new FailureLimiter(20, WINDOW);
/** «¿Olvidaste tu contraseña?»: cuenta cada petición (no solo fallos), por IP y por email. */
export const forgotByIp = new FailureLimiter(5, WINDOW);
export const forgotByAccount = new FailureLimiter(3, 60 * 60_000);
/** Contraseña de sitio: por IP+slug. */
export const sitePassword = new FailureLimiter(20, WINDOW);

/** Semáforo: limita cuántos hashes scrypt corren a la vez (el pool de libuv también atiende el disco). */
export class Semaphore {
  private free: number;
  private queue: (() => void)[] = [];
  constructor(n: number) {
    this.free = n;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((r) => this.queue.push(r));
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.free++;
    }
  }
}

/** Descompresión de zips (memoria) y escritura de sitios (disco): máx. 2 a la vez cada una. */
export const unzipSlots = new Semaphore(2);
export const deploySlots = new Semaphore(2);
