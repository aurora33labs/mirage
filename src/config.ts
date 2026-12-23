// Configuración de la instancia (variables de entorno). Sin dependencias de otros módulos.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const env = process.env;
const bool = (v: string | undefined, def: boolean) => (v === undefined || v === '' ? def : !/^(0|false|no|off)$/i.test(v));

export const VERSION: string = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')).version;
export const PORT = Number(env.PORT || 3000);

/** URL pública: PUBLIC_URL → dominio de Railway → localhost. */
export const PUBLIC_URL = (
  env.PUBLIC_URL ||
  (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`)
).replace(/\/+$/, '');

export const APP_NAME = (env.APP_NAME || 'Mirage').trim().slice(0, 40) || 'Mirage';

// Apoyo al proyecto (Ko-fi). Solo se muestra en el panel, nunca en los sitios publicados.
export const DEFAULT_SUPPORT_URL = 'https://ko-fi.com/aurora33';
export const SUPPORT_URL = env.SUPPORT_URL || DEFAULT_SUPPORT_URL;
export const SHOW_SUPPORT = bool(env.SHOW_SUPPORT, true) && /^https?:\/\//.test(SUPPORT_URL);
/** Si SUPPORT_URL es una página de Ko-fi, URL de su panel embebible (la misma que usa su widget oficial). */
export const KOFI_EMBED_URL = (() => {
  const m = /^https:\/\/(?:www\.)?ko-fi\.com\/([A-Za-z0-9_]+)\/?$/.exec(SUPPORT_URL);
  return m ? `https://ko-fi.com/${m[1]}/?hidefeed=true&widget=true&embed=true` : '';
})();

const num = (v: string | undefined, def: number, min: number, max: number) => {
  const n = Number(v);
  return v === undefined || v === '' || !Number.isFinite(n) ? def : Math.max(min, Math.min(max, n));
};
export const MAX_UPLOAD_MB = num(env.MAX_UPLOAD_MB, 100, 1, 4096);
export const MAX_VERSIONS = Math.max(0, Math.min(50, Number(env.MAX_VERSIONS ?? 5)));

/** Opciones de expiración aceptadas (API, CLI, MCP, panel). */
export const EXPIRY_OPTIONS = { never: 0, '1h': 3600, '1d': 86400, '7d': 7 * 86400, '30d': 30 * 86400 } as const;
export type Expiry = keyof typeof EXPIRY_OPTIONS;
export const DEFAULT_EXPIRY: Expiry = (env.DEFAULT_EXPIRY && env.DEFAULT_EXPIRY in EXPIRY_OPTIONS ? env.DEFAULT_EXPIRY : 'never') as Expiry;
export const isExpiry = (v: unknown): v is Expiry => typeof v === 'string' && v in EXPIRY_OPTIONS;

/** Días que un sitio borrado (o expirado) pasa en la papelera antes de purgarse. 0 = se borra al instante. */
export const TRASH_DAYS = num(env.TRASH_DAYS, 7, 0, 365);
/** Cuota por defecto por usuario en MB (sitios + versiones). 0 o vacío = ilimitada. users.quota_mb la sobreescribe. */
export const DEFAULT_QUOTA_MB = num(env.DEFAULT_QUOTA_MB, 0, 0, 1024 * 1024);
/** Máximo de sitios por usuario. 0 o vacío = ilimitado. users.max_sites lo sobreescribe. */
export const DEFAULT_MAX_SITES = num(env.DEFAULT_MAX_SITES, 0, 0, 1_000_000);
/** Tope total de Mirage en MB (sitios + versiones + papelera de todos). 0 = sin límite. El panel (Administración →
 *  Almacenamiento) lo sobreescribe. */
export const STORAGE_LIMIT_MB = num(env.STORAGE_LIMIT_MB, 0, 0, 1024 * 1024 * 1024);
/** Disco libre mínimo en MB: por debajo no se aceptan publicaciones (protege la base y los respaldos). */
export const DISK_RESERVE_MB = num(env.DISK_RESERVE_MB, 1024, 0, 1024 * 1024 * 1024);
/** Máximo para una expiración con fecha (ISO 8601): un año desde ahora (+1 día de margen por zonas horarias). */
export const MAX_EXPIRY_SECONDS = 366 * 86400;
