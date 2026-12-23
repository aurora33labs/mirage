// Avatares vectoriales (sin subidas): 10 dibujos propios en un viewBox 0 0 40 40, recortados en círculo por el
// contenedor (.av). La figura usa `currentColor` sobre un fondo teñido; los "huecos" (ojos, nieve…) usan la clase
// `b` (color de fondo) y los medios tonos `opacity`. Se guardan como users.avatar = "<id>:<color>"; null → uno
// determinista a partir del id del usuario. app.js recibe AVATARS como JSON (#avatars) para el selector.
import type { User } from '../types.ts';

export type AvatarGroup = 'formal' | 'semi' | 'fun';
export type AvatarDef = { id: string; group: AvatarGroup; svg: string };

// Convenciones dentro de cada dibujo: fill="currentColor" heredado del <svg>; class="b" = color de fondo;
// class="bs" = trazo del color de fondo; opacity .7 / .4 = tonos medios.
export const AVATARS: AvatarDef[] = [
  // ---------- formales ----------
  {
    id: 'arch',
    group: 'formal',
    svg:
      '<path d="M10.5 31V19.5a9.5 9.5 0 0 1 19 0V31h-5.5V19.5a4 4 0 0 0-8 0V31z"/>' +
      '<rect x="8" y="31.5" width="24" height="3" rx="1.5" opacity=".45"/>' +
      '<circle cx="20" cy="9" r="2" opacity=".45"/>',
  },
  {
    id: 'facets',
    group: 'formal',
    svg:
      '<path d="M20 6 32.1 13 20 20 7.9 13z" opacity=".4"/>' +
      '<path d="M7.9 13 20 20v14L7.9 27z"/>' +
      '<path d="M32.1 13 20 20v14l12.1-7z" opacity=".7"/>' +
      '<path class="bs" d="M20 20v14M20 20 7.9 13M20 20l12.1-7" fill="none" stroke-width="1.3"/>',
  },
  {
    id: 'ripples',
    group: 'formal',
    svg:
      '<circle cx="20" cy="20" r="4.5"/>' +
      '<circle cx="20" cy="20" r="9.5" fill="none" stroke="currentColor" stroke-width="2.6" opacity=".7"/>' +
      '<circle cx="20" cy="20" r="15" fill="none" stroke="currentColor" stroke-width="2.6" opacity=".4"/>',
  },
  // ---------- semiserios ----------
  {
    id: 'summit',
    group: 'semi',
    svg:
      '<circle cx="28.5" cy="12" r="4.5" opacity=".55"/>' +
      '<path d="M18 41 29 24l13 17z" opacity=".7"/>' +
      '<path d="M2 41 17 16l15 25z"/>' +
      '<path class="b" opacity=".6" d="m17 16 4.5 7.5-2.2-1.2L17 24.6l-2.3-2.3-2.2 1.2z"/>',
  },
  {
    id: 'planet',
    group: 'semi',
    svg:
      '<g transform="rotate(-20 20 20)">' +
      '<ellipse cx="20" cy="20" rx="15.5" ry="5.4" fill="none" stroke="currentColor" stroke-width="2.2" opacity=".5"/>' +
      '<circle cx="20" cy="20" r="8.2"/>' +
      '<path class="bs" d="M4.5 20a15.5 5.4 0 0 0 31 0" fill="none" stroke-width="4.4"/>' +
      '<path d="M4.5 20a15.5 5.4 0 0 0 31 0" fill="none" stroke="currentColor" stroke-width="2.2"/>' +
      '</g>' +
      '<circle cx="9" cy="9.5" r="1.4" opacity=".55"/><circle cx="31.5" cy="31" r="1.1" opacity=".55"/>',
  },
  {
    id: 'bird',
    group: 'semi',
    svg:
      '<path d="M15.5 24 22.5 6.5 25.5 24z" opacity=".45"/>' +
      '<path d="M13 25.5 4.5 15.5 18 23z" opacity=".7"/>' +
      '<path d="M11 25.5 20 21l9 4.5-9 6.5z"/>' +
      '<path d="M26 25.5 32.5 11.5 30 26z" opacity=".7"/>' +
      '<path d="m32.5 11.5 4.5 4.5-5.2-1.6z"/>' +
      '<path class="bs" d="M20 21v11" fill="none" stroke-width="1.1" opacity=".5"/>',
  },
  // ---------- divertidos ----------
  {
    id: 'cat',
    group: 'fun',
    svg:
      '<path d="M8 41V25.5c0-3.6.9-7 2.4-9.6L9.6 7l7.2 4.6a14 14 0 0 1 6.4 0L30.4 7l-.8 8.9c1.5 2.6 2.4 6 2.4 9.6V41z"/>' +
      '<path d="m12.2 10.6 3 2-2.6 1.8z" opacity=".4" class="b"/>' +
      '<path d="m27.8 10.6-3 2 2.6 1.8z" opacity=".4" class="b"/>' +
      '<ellipse class="b" cx="15.2" cy="22.5" rx="2.2" ry="2.8"/><ellipse class="b" cx="24.8" cy="22.5" rx="2.2" ry="2.8"/>' +
      '<path class="b" d="M18.4 27.2h3.2L20 29.2z"/>' +
      '<path class="bs" d="M15.5 30.2 10 29.4M15.5 31.8l-5 1.6M24.5 30.2l5.5-.8M24.5 31.8l5 1.6" fill="none" stroke-width="1" stroke-linecap="round"/>',
  },
  {
    id: 'robot',
    group: 'fun',
    svg:
      '<path d="M20 6.5V11" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
      '<circle cx="20" cy="5.5" r="2.4" opacity=".7"/>' +
      '<rect x="6.5" y="16" width="3" height="7" rx="1.2" opacity=".7"/><rect x="30.5" y="16" width="3" height="7" rx="1.2" opacity=".7"/>' +
      '<rect x="9" y="11" width="22" height="17.5" rx="5"/>' +
      '<circle class="b" cx="15.5" cy="18.5" r="3.2"/><circle class="b" cx="24.5" cy="18.5" r="3.2"/>' +
      '<circle cx="16.2" cy="18.9" r="1.4"/><circle cx="25.2" cy="18.9" r="1.4"/>' +
      '<rect class="b" x="15" y="23.5" width="10" height="2.4" rx="1.2"/>' +
      '<rect x="15.5" y="28" width="9" height="3" opacity=".7"/>' +
      '<rect x="8" y="31" width="24" height="12" rx="5"/>' +
      '<circle class="b" cx="20" cy="35.5" r="1.6"/>',
  },
  {
    id: 'ghost',
    group: 'fun',
    svg:
      '<ellipse cx="20" cy="36.5" rx="8" ry="1.6" opacity=".35"/>' +
      '<g transform="rotate(-6 20 20)">' +
      '<path d="M10 33V18.5a10 10 0 0 1 20 0V33q-1.67 2.6-3.33 0t-3.34 0-3.33 0-3.33 0-3.34 0-3.33 0z"/>' +
      '<ellipse class="b" cx="16" cy="19" rx="1.9" ry="2.7"/><ellipse class="b" cx="24" cy="19" rx="1.9" ry="2.7"/>' +
      '<ellipse class="b" cx="20" cy="25.2" rx="1.7" ry="2.1"/>' +
      '<circle class="b" cx="13" cy="23.5" r="1.6" opacity=".45"/><circle class="b" cx="27" cy="23.5" r="1.6" opacity=".45"/>' +
      '</g>',
  },
  {
    id: 'cactus',
    group: 'fun',
    svg:
      '<path d="M17.5 23.5h-3.2a2 2 0 0 1-2-2V16" fill="none" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M22.5 20.5h3.2a2 2 0 0 0 2-2v-5" fill="none" stroke="currentColor" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<rect x="15.8" y="9" width="8.4" height="22" rx="4.2"/>' +
      '<circle cx="20" cy="8" r="2.4" opacity=".45"/>' +
      '<circle class="b" cx="18.2" cy="17.2" r="1"/><circle class="b" cx="21.8" cy="17.2" r="1"/>' +
      '<path class="bs" d="M18.6 20.2q1.4 1.2 2.8 0" fill="none" stroke-width="1" stroke-linecap="round"/>' +
      '<path d="M12.5 29.5h15l-1.6 9.5H14.1z" opacity=".7"/>' +
      '<rect x="11.5" y="28" width="17" height="3.4" rx="1.2"/>',
  },
];

export const AVATAR_IDS = AVATARS.map((a) => a.id);

/** Paleta: fondo teñido + figura, en claro y oscuro. Cada par cumple ≥ 3:1 (WCAG 1.4.11) — ver test/account.test.ts. */
export const AVATAR_COLORS: Record<string, { light: [string, string]; dark: [string, string] }> = {
  violet: { light: ['#ede9fe', '#6d28d9'], dark: ['#2e1065', '#c4b5fd'] },
  blue: { light: ['#dbeafe', '#1d4ed8'], dark: ['#172554', '#93c5fd'] },
  teal: { light: ['#ccfbf1', '#0f766e'], dark: ['#042f2e', '#5eead4'] },
  green: { light: ['#dcfce7', '#15803d'], dark: ['#052e16', '#86efac'] },
  amber: { light: ['#fef3c7', '#b45309'], dark: ['#451a03', '#fcd34d'] },
  orange: { light: ['#ffedd5', '#c2410c'], dark: ['#431407', '#fdba74'] },
  rose: { light: ['#ffe4e6', '#be123c'], dark: ['#4c0519', '#fda4af'] },
  slate: { light: ['#e2e8f0', '#334155'], dark: ['#1e293b', '#cbd5e1'] },
};
export const AVATAR_COLOR_IDS = Object.keys(AVATAR_COLORS);

/** "<id>:<color>" válido. */
export function isAvatar(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const [id, color, extra] = v.split(':');
  return extra === undefined && AVATAR_IDS.includes(id) && AVATAR_COLOR_IDS.includes(color);
}

/** Hash entero estable (el mismo en app.js: defaultAvatar). */
function mix(n: number): number {
  let h = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Avatar por defecto (determinista) de un usuario sin elección. */
export function defaultAvatar(userId: number): string {
  const h = mix(userId);
  return `${AVATAR_IDS[h % AVATAR_IDS.length]}:${AVATAR_COLOR_IDS[(h >>> 8) % AVATAR_COLOR_IDS.length]}`;
}

export function resolveAvatar(u: Pick<User, 'id' | 'avatar'>): { id: string; color: string } {
  const v = isAvatar(u.avatar) ? u.avatar : defaultAvatar(u.id);
  const [id, color] = v.split(':');
  return { id, color };
}

/** SVG del avatar dentro de su contenedor circular (decorativo: el nombre ya está al lado). */
export function avatarSvg(u: Pick<User, 'id' | 'avatar'>, size = 28): string {
  const { id, color } = resolveAvatar(u);
  const def = AVATARS.find((a) => a.id === id)!;
  return `<span class="av" data-avc="${color}" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 40 40" width="${size}" height="${size}" fill="currentColor" focusable="false">${def.svg}</svg></span>`;
}

/** CSS de la paleta (se inserta en <head>: única fuente de verdad junto a AVATAR_COLORS). */
export function avatarCss(): string {
  const rules = (sel: string, k: 'light' | 'dark') =>
    Object.entries(AVATAR_COLORS)
      .map(([c, v]) => `${sel}.av[data-avc="${c}"]{--av-bg:${v[k][0]};--av-fg:${v[k][1]}}`)
      .join('');
  return (
    '.av{flex:none;display:inline-flex;border-radius:50%;overflow:hidden;background:var(--av-bg);color:var(--av-fg)}' +
    '.av svg{display:block;width:100%;height:100%}.av .b{fill:var(--av-bg)}.av .bs{stroke:var(--av-bg)}' +
    rules('', 'light') +
    `@media (prefers-color-scheme: dark){${rules(':root:not([data-theme="light"]) ', 'dark')}}` +
    rules(':root[data-theme="dark"] ', 'dark')
  );
}

/** Datos para app.js (#avatars). */
export const AVATARS_CLIENT = { avatars: AVATARS, colors: AVATAR_COLOR_IDS };
