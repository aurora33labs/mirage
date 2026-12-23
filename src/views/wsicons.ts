// Iconos de workspace: una figura de trazo (viewBox 24) sobre un cuadro con uno de los colores de avatar.
// Se guardan como "<figura>:<color>" (workspaces.icon); NULL = uno determinista según el slug.
import { ICON_PATHS } from './icons.ts';
import { AVATAR_COLOR_IDS } from './avatars.ts';

export const WS_ICON_PATHS: Record<string, string> = {
  rocket: '<path d="M5 15c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.9.7-2.2-.1-3a2.2 2.2 0 0 0-2.9 0z"/><path d="M12 15 9 12a22 22 0 0 1 2-4 12.9 12.9 0 0 1 11-6c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/><path d="M9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  chart: '<path d="M3 3v18h18"/><path d="M8 16v-4M12.5 16V8M17 16v-6"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
  megaphone: '<path d="M3 11v3a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1z"/><path d="M17 9a4 4 0 0 1 0 6M7 15l1.5 5h2.5l-1-4"/>',
  code: '<path d="m8 6-6 6 6 6M16 6l6 6-6 6M14 4l-4 16"/>',
  palette: '<path d="M12 21a9 9 0 1 1 9-9c0 2.5-2 3.5-3.5 3.5H15a2 2 0 0 0-1.5 3.3c.6.7.2 2.2-1.5 2.2z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7" r="1"/>',
  flask: '<path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3"/><path d="M7 15h10"/>',
  folder: ICON_PATHS.folder,
  layers: ICON_PATHS.layers,
  globe: ICON_PATHS.globe,
  users: ICON_PATHS.users,
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  cap: '<path d="M2 9.5 12 5l10 4.5-10 4.5z"/><path d="M6 11.5V16c2 2 10 2 12 0v-4.5M22 9.5V15"/>',
  heart: ICON_PATHS.heart,
};
export const WS_ICON_IDS = Object.keys(WS_ICON_PATHS);

/** "<figura>:<color>" válido. */
export function isWsIcon(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const [id, color, extra] = v.split(':');
  return extra === undefined && WS_ICON_IDS.includes(id) && AVATAR_COLOR_IDS.includes(color);
}

/** Icono por defecto, estable para un slug (FNV-1a; el mismo en app.js: defaultWsIcon). */
export function defaultWsIcon(slug: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 0x01000193);
  h >>>= 0;
  return `${WS_ICON_IDS[h % WS_ICON_IDS.length]}:${AVATAR_COLOR_IDS[(h >>> 8) % AVATAR_COLOR_IDS.length]}`;
}

export function resolveWsIcon(w: { slug: string; icon?: string | null }): { id: string; color: string } {
  const [id, color] = (isWsIcon(w.icon) ? w.icon : defaultWsIcon(w.slug)).split(':');
  return { id, color };
}

/** Cuadro con la figura (decorativo: el nombre del workspace va al lado). Colores: .av[data-avc] (avatarCss). */
export function wsIconHtml(w: { slug: string; icon?: string | null }, size = 20): string {
  const { id, color } = resolveWsIcon(w);
  const s = Math.round(size * 0.66);
  return `<span class="av ws-ic" data-avc="${color}" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false">${WS_ICON_PATHS[id]}</svg></span>`;
}

/** Datos para app.js (#wsicons). */
export const WS_ICONS_CLIENT = { icons: WS_ICON_PATHS, colors: AVATAR_COLOR_IDS };
