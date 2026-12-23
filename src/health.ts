// Estado interno para Aurora Status (GET /api/aurora/health).
// Sin token (o con uno incorrecto) solo dice { status }; con Authorization: Bearer <AURORA_HEALTH_TOKEN> agrega
// las revisiones y la versión. /healthz sigue siendo el trivial que usan Docker y Railway para reiniciar.
// No requiere sesión, no redirige y no escribe en la base.
import { createHash, timingSafeEqual } from 'node:crypto';
import * as db from './db.ts';
import { mailStatus, lastMailResult } from './mail.ts';
import { serverStorage } from './storage.ts';

export type HealthStatus = 'ok' | 'degraded' | 'down';
export type Check = { key: string; label: string; status: HealthStatus; detail?: string; latencyMs?: number; checkedAt?: string };

const TOKEN = (process.env.AURORA_HEALTH_TOKEN || '').trim();
const COMMIT = (process.env.GIT_COMMIT || process.env.RAILWAY_GIT_COMMIT_SHA || '').trim().slice(0, 12);
const STARTED_AT = new Date().toISOString();
/** Tiempo máximo de cada revisión; la respuesta completa queda muy por debajo de los 5 s. */
const CHECK_TIMEOUT_MS = 2000;
const HOUR = 3600_000;

const sha = (s: string) => createHash('sha256').update(s).digest();
/** true si la petición trae el token correcto. Sin AURORA_HEALTH_TOKEN nunca hay detalle. */
export function healthAuthorized(authorization: string | undefined): boolean {
  if (!TOKEN || !authorization) return false;
  const m = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  // Se comparan los hashes: misma longitud siempre, en tiempo constante
  return !!m && timingSafeEqual(sha(m[1]!.trim()), sha(TOKEN));
}

// ---------- tareas periódicas (expiración y papelera, cada hora) ----------
let lastSweep: { at: number; ok: boolean } | null = null;
/** Lo llama el barrido horario de server.ts al terminar. */
export function noteSweep(ok: boolean): void {
  lastSweep = { at: Date.now(), ok };
}

const ago = (ms: number) => {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'hace menos de 1 min';
  if (min < 120) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
};
const MB = 1024 * 1024;
const size = (b: number) => (b >= 1024 * MB ? `${(b / (1024 * MB)).toFixed(1)} GB` : `${Math.round(b / MB)} MB`);

function checkDb(): Check {
  const t0 = performance.now();
  db.db.prepare('SELECT 1').get();
  return { key: 'db', label: 'Base de datos', status: 'ok', latencyMs: Math.round(performance.now() - t0) };
}

// El tamaño ocupado suma todos los sitios: se guarda 60 s
let storageCache: { at: number; check: Check } | null = null;
function checkStorage(): Check {
  if (storageCache && Date.now() - storageCache.at < 60_000) return storageCache.check;
  const s = serverStorage();
  const used = s.limit !== null ? `${size(s.used)} de ${size(s.limit)}` : `${size(s.used)} usados`;
  const free = s.disk ? `, ${size(s.disk.free)} libres en disco` : '';
  const check: Check = s.full
    ? { key: 'storage', label: 'Almacenamiento', status: 'degraded', detail: `Lleno: no se aceptan publicaciones nuevas (${used}${free})` }
    : s.warn
      ? { key: 'storage', label: 'Almacenamiento', status: 'degraded', detail: `Cerca del tope: ${used}${free}` }
      : { key: 'storage', label: 'Almacenamiento', status: 'ok', detail: `${used}${free}` };
  storageCache = { at: Date.now(), check };
  return check;
}

function checkMail(): Check {
  const st = mailStatus();
  const base = { key: 'email', label: 'Correo' } as const;
  if (!st.provider) return { ...base, status: 'ok', detail: 'Sin proveedor: invitaciones y recuperación solo por enlace copiado' };
  if (st.provider === 'smtp' && st.smtpPassUnreadable) return { ...base, status: 'degraded', detail: 'La contraseña SMTP guardada no se puede leer; hay que volver a escribirla' };
  const last = lastMailResult();
  const via = st.provider === 'resend' ? 'Resend' : 'SMTP';
  if (!last) return { ...base, status: 'ok', detail: `${via}; sin envíos registrados` };
  const checkedAt = new Date(last.at).toISOString();
  if (!last.ok) return { ...base, status: 'degraded', detail: `${via}: el último envío falló (${ago(Date.now() - last.at)})`, checkedAt };
  return { ...base, status: 'ok', detail: `${via}: último envío correcto ${ago(Date.now() - last.at)}`, checkedAt };
}

function checkSweep(): Check {
  const base = { key: 'cron', label: 'Limpieza periódica' } as const;
  // Corre al arrancar y cada hora; antes de la primera vuelta todavía no hay dato
  if (!lastSweep) return { ...base, status: 'ok', detail: 'Todavía no termina la primera vuelta' };
  const age = Date.now() - lastSweep.at;
  const checkedAt = new Date(lastSweep.at).toISOString();
  if (age > 2 * HOUR) return { ...base, status: 'degraded', detail: `Sin correr desde ${ago(age)}`, checkedAt };
  if (!lastSweep.ok) return { ...base, status: 'degraded', detail: `La última vuelta tuvo errores (${ago(age)})`, checkedAt };
  return { ...base, status: 'ok', detail: `Última vuelta ${ago(age)}`, checkedAt };
}

/** Corre una revisión con límite de tiempo. Si lanza o tarda, se reporta con `failStatus` sin detalles del error. */
async function run(key: string, label: string, failStatus: HealthStatus, fn: () => Check | Promise<Check>): Promise<Check> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Check>((res) => {
    timer = setTimeout(() => res({ key, label, status: failStatus, detail: `Sin respuesta en ${CHECK_TIMEOUT_MS / 1000} s` }), CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([Promise.resolve().then(fn), timeout]);
  } catch (e) {
    console.error(`[health] ${key}`, e);
    return { key, label, status: failStatus, detail: 'La revisión falló' };
  } finally {
    clearTimeout(timer);
  }
}

const RANK: Record<HealthStatus, number> = { ok: 0, degraded: 1, down: 2 };

export async function health(detailed: boolean): Promise<{ status: HealthStatus; checks?: Check[]; version?: { commit?: string; deployedAt: string } }> {
  const checks = await Promise.all([
    run('db', 'Base de datos', 'down', checkDb),
    run('storage', 'Almacenamiento', 'degraded', checkStorage),
    run('email', 'Correo', 'degraded', checkMail),
    run('cron', 'Limpieza periódica', 'degraded', checkSweep),
  ]);
  const status = checks.reduce<HealthStatus>((w, c) => (RANK[c.status] > RANK[w] ? c.status : w), 'ok');
  if (!detailed) return { status };
  return { status, checks, version: { ...(COMMIT ? { commit: COMMIT } : {}), deployedAt: STARTED_AT } };
}
