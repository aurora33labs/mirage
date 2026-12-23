// Internacionalización. Diccionarios por idioma divididos en partes (ui = panel, server = API/MCP,
// sites = papelera/caducidad/descargas/cuotas/renombrar, account = perfil/avatares/tokens/usuarios)
// que se combinan aquí. `en` es la referencia: define las claves; los demás idiomas deben tener las mismas.
//
// Claves planas con namespace ("nav.sites", "err.slugTaken"). Interpolación con {param}.
// Plurales: claves "<base>.one" / "<base>.other" y tp(locale, base, count, params).
import enUi from './en.ui.ts';
import esUi from './es.ui.ts';
import enServer from './en.server.ts';
import esServer from './es.server.ts';
import enSites from './en.sites.ts';
import esSites from './es.sites.ts';
import enAccount from './en.account.ts';
import esAccount from './es.account.ts';
import enWorkspaces from './en.workspaces.ts';
import esWorkspaces from './es.workspaces.ts';
import enInvites from './en.invites.ts';
import esInvites from './es.invites.ts';
import enStats from './en.stats.ts';
import esStats from './es.stats.ts';
import enTags from './en.tags.ts';
import esTags from './es.tags.ts';

export const LOCALES = ['es', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const LOCALE_NAMES: Record<Locale, string> = { es: 'Español', en: 'English' };

export type Params = Record<string, string | number>;
type Dict = Record<string, string>;

const DICTS: Record<Locale, Dict> = {
  en: { ...enUi, ...enServer, ...enSites, ...enAccount, ...enWorkspaces, ...enInvites, ...enStats, ...enTags },
  es: { ...esUi, ...esServer, ...esSites, ...esAccount, ...esWorkspaces, ...esInvites, ...esStats, ...esTags },
};

export const isLocale = (v: unknown): v is Locale => typeof v === 'string' && (LOCALES as readonly string[]).includes(v);

export const DEFAULT_LOCALE: Locale = (() => {
  const v = (process.env.DEFAULT_LOCALE || '').trim().toLowerCase();
  if (!v) return 'es';
  if (isLocale(v)) return v;
  console.warn(`[i18n] DEFAULT_LOCALE="${v}" no soportado (${LOCALES.join(', ')}); se usa "es"`);
  return 'es';
})();

function format(s: string, params?: Params): string {
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (params[k] !== undefined ? String(params[k]) : m));
}

/** Traduce `key`. Si falta en el idioma, usa inglés; si tampoco existe, devuelve la clave. */
export function t(locale: Locale, key: string, params?: Params): string {
  const s = DICTS[locale]?.[key] ?? DICTS.en[key];
  return s === undefined ? key : format(s, params);
}

/** Plural: busca "<base>.<categoría>" (one/other…); `count` se pasa también como {count}. */
export function tp(locale: Locale, base: string, count: number, params?: Params): string {
  const cat = new Intl.PluralRules(locale).select(count);
  const key = DICTS[locale]?.[`${base}.${cat}`] !== undefined || DICTS.en[`${base}.${cat}`] !== undefined ? `${base}.${cat}` : `${base}.other`;
  return t(locale, key, { count, ...params });
}

/** Elige el mejor idioma soportado a partir de un header Accept-Language; null si ninguno encaja. */
export function negotiate(header: string | undefined | null): Locale | null {
  if (!header) return null;
  const prefs = header
    .split(',')
    .map((part, i) => {
      const [tag, ...rest] = part.trim().split(';');
      const q = rest.map((r) => r.trim()).find((r) => r.startsWith('q='));
      const qv = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim().toLowerCase(), q: Number.isFinite(qv) ? qv : 0, i };
    })
    .filter((p) => p.tag && p.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const p of prefs) {
    const base = p.tag.split('-')[0];
    if (isLocale(base)) return base;
  }
  return null;
}

/** Mensajes para el navegador (claves "ui.*"), sin el prefijo. */
export function clientMessages(locale: Locale): Dict {
  const out: Dict = {};
  for (const [k, v] of Object.entries(DICTS.en)) if (k.startsWith('ui.')) out[k.slice(3)] = v;
  for (const [k, v] of Object.entries(DICTS[locale])) if (k.startsWith('ui.')) out[k.slice(3)] = v;
  return out;
}

/** Claves de cada idioma (para la prueba de completitud). */
export function keysOf(locale: Locale): string[] {
  return Object.keys(DICTS[locale]).sort();
}
