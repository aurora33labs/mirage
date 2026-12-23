import type { User, Site, Workspace } from '../types.ts';
import { MAX_UPLOAD_MB } from '../config.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';
import { esc, layout, wsRole } from './html.ts';
import { icon } from './icons.ts';
import { wsIconHtml } from './wsicons.ts';
import { avatarSvg } from './avatars.ts';
import { pageHead, sitesSection, detailDrawer, publishDialog, dropOverlay, qrDialog } from './parts.ts';

/** Dashboard de un espacio: Personal (`workspace` vacío) o un workspace (`/?workspace=<slug>`).
 *  Un workspace desconocido o ajeno muestra un estado vacío (lo pinta app.js). */
export function dashboardPage(opts: {
  user: User;
  sites: Site[];
  workspaces?: Workspace[];
  workspace?: string | null;
  publicUrl: string;
  locale: Locale;
}): string {
  const { locale, user } = opts;
  const workspaces = opts.workspaces ?? [];
  const publicUrl = opts.publicUrl.replace(/\/+$/, '');
  const wsSlug = opts.workspace || null;
  const ws = wsSlug ? workspaces.find((w) => w.slug === wsSlug) : undefined;
  const role = ws ? wsRole(user, ws) : wsSlug ? null : 'owner';
  const membersBtn = ws
    ? `<button type="button" class="btn" id="btn-members" aria-label="${esc(t(locale, 'ws.membersAria', { name: ws.name }))}">${icon('users')}<span>${esc(t(locale, 'ws.members'))}</span></button>`
    : '';
  const title = ws ? ws.name : wsSlug ? t(locale, 'ws.notFoundTitle') : t(locale, 'ui.ws.personal');
  const body = `${pageHead(title, {
    lead: ws ? wsIconHtml(ws, 32) : wsSlug ? undefined : avatarSvg(user, 32),
    countId: ws || !wsSlug ? 'sites-count' : undefined,
    badge: ws ? `<span class="role-pill" data-role="${esc(role)}">${esc(t(locale, `ui.ws.role.${role}`))}</span>` : undefined,
    sub: ws ? `/s/${ws.slug}/` : undefined,
    subMono: true,
    actions: membersBtn || undefined, // «Nuevo sitio» vive en la barra lateral (y en la barra superior en móvil)
  })}
${sitesSection(locale, { admin: false })}
${publishDialog(locale)}
${dropOverlay(locale)}
${detailDrawer(locale, user.role === 'admin')}
${qrDialog(locale)}`;

  return layout(title, body, {
    page: 'dashboard',
    user,
    locale,
    workspaces,
    space: ws ? ws.slug : wsSlug ? '' : null,
    scripts: ['/static/fflate.min.js', '/static/qr.js'],
    data: {
      user,
      sites: opts.sites,
      workspaces,
      workspace: wsSlug,
      role,
      publicUrl,
      maxUploadMb: MAX_UPLOAD_MB,
    },
  });
}
