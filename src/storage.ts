// Tope de almacenamiento del servidor: lo que ocupa Mirage en total (sitios, versiones y papelera de todos) y el
// disco libre mínimo. Se configura en Administración → Almacenamiento (tabla settings); el entorno da el valor
// inicial (STORAGE_LIMIT_MB, DISK_RESERVE_MB). Al llegar al tope solo se rechazan publicaciones nuevas.
import { statfsSync } from 'node:fs';
import * as db from './db.ts';
import { DeployError } from './deploy.ts';
import { STORAGE_LIMIT_MB, DISK_RESERVE_MB } from './config.ts';

const MB = 1024 * 1024;
const K = { limit: 'storage.limit_mb', reserve: 'storage.reserve_mb' } as const;
/** Por encima de esta fracción del tope (o de la reserva ×2 de disco libre) el panel avisa. */
export const WARN_AT = 0.8;

const setting = (key: string, def: number) => {
  const v = db.getSetting(key);
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : def;
};
export const limitMb = () => setting(K.limit, STORAGE_LIMIT_MB);
export const reserveMb = () => setting(K.reserve, DISK_RESERVE_MB);

export function diskInfo(): { total: number; free: number } | null {
  try {
    const s = statfsSync(db.DATA_DIR);
    return { total: Number(s.blocks) * Number(s.bsize), free: Number(s.bavail) * Number(s.bsize) };
  } catch {
    return null;
  }
}

export type ServerStorage = {
  used: number;
  live: number;
  versions: number;
  trash: number;
  /** Tope en bytes; null = sin límite. */
  limit: number | null;
  reserve: number;
  disk: { total: number; free: number } | null;
  /** Se pasó del 80 % del tope, o el disco libre está por debajo del doble de la reserva. */
  warn: boolean;
  /** Ya no se aceptan publicaciones (tope alcanzado o disco por debajo de la reserva). */
  full: boolean;
};

export function serverStorage(): ServerStorage {
  const s = db.statsStorage({ kind: 'server' });
  const used = s.live + s.versions + s.trash; // la papelera también ocupa disco
  const lim = limitMb();
  const limit = lim > 0 ? Math.round(lim * MB) : null;
  const reserve = Math.round(reserveMb() * MB);
  const disk = diskInfo();
  const full = (limit !== null && used >= limit) || (!!disk && disk.free < reserve);
  const warn = full || (limit !== null && used >= limit * WARN_AT) || (!!disk && reserve > 0 && disk.free < reserve * 2);
  return { used, live: s.live, versions: s.versions, trash: s.trash, limit, reserve, disk, warn, full };
}

const fmt = (b: number) => (b >= 1024 * MB ? `${(b / (1024 * MB)).toFixed(b >= 10 * 1024 * MB ? 0 : 1)} GB` : `${b >= 10 * MB ? Math.round(b / MB) : (b / MB).toFixed(1)} MB`);

/** ¿Caben `delta` bytes netos más en el servidor? `incoming` = lo que se escribe en disco mientras tanto
 *  (el contenido nuevo completo). Lo que no aumenta el uso se permite aunque ya se esté por encima del tope. */
export function checkServerRoom(delta: number, incoming = Math.max(0, delta)): void {
  const st = serverStorage();
  if (st.limit !== null && delta > 0 && st.used + delta > st.limit)
    throw new DeployError('err.serverStorageFull', { used: fmt(st.used), limit: fmt(st.limit), size: fmt(Math.max(0, delta)) }, 413);
  if (st.disk && incoming > 0 && st.disk.free - incoming < st.reserve)
    throw new DeployError('err.diskLow', { free: fmt(st.disk.free), reserve: fmt(st.reserve) }, 507);
}

/** Guarda el tope y la reserva (en MB; 0 = sin tope). Valida rangos. */
export function saveStorageSettings(b: Record<string, unknown>): ServerStorage {
  const parse = (v: unknown, field: string) => {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1024 * 1024 * 1024) throw new DeployError('err.invalidField', { field });
    return Math.round(n);
  };
  if (b.limit_mb !== undefined) db.setSetting(K.limit, String(parse(b.limit_mb, 'limit_mb')));
  if (b.reserve_mb !== undefined) db.setSetting(K.reserve, String(parse(b.reserve_mb, 'reserve_mb')));
  return serverStorage();
}
