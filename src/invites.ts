// Invitaciones (solo admin) y enlaces para restablecer la contraseña.
// Un enlace es un token aleatorio de un solo uso; en la base solo queda su hash. Invitación: 48 h; restablecer: 1 h.
// Se envía por correo si hay proveedor (mail.ts) y el enlace se devuelve siempre para poder copiarlo.
// Lanzan DeployError(clave i18n, params?, status), igual que sites.ts / workspaces.ts; los usan la API HTTP y el MCP.
import { randomBytes } from 'node:crypto';
import * as db from './db.ts';
import { PUBLIC_URL, sha256 } from './auth.ts';
import { APP_NAME } from './config.ts';
import { DeployError } from './deploy.ts';
import { t } from './i18n/index.ts';
import type { Locale } from './i18n/index.ts';
import { mailEnabled, mailStatus, renderMail, sendMail } from './mail.ts';
import { ROLES } from './workspaces.ts';
import type { User, UserRow, WorkspaceRole } from './types.ts';

export const INVITE_HOURS = 48;
export const RESET_MINUTES = 60;

const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
const newToken = () => randomBytes(32).toString('base64url');
export const inviteUrl = (token: string) => `${PUBLIC_URL}/invite/${token}`;
export const resetUrl = (token: string) => `${PUBLIC_URL}/reset/${token}`;

function adminOnly(user: User): void {
  if (user.role !== 'admin') throw new DeployError('err.adminOnly', 403);
}

export type InviteStatus = 'pending' | 'expired' | 'accepted';
export type InviteAccessView = { workspace: string; name: string; role: WorkspaceRole };
export type Invite = {
  id: number;
  email: string;
  role: 'admin' | 'user';
  access: InviteAccessView[];
  status: InviteStatus;
  invited_by: { email: string; name: string } | null;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
};
/** Resultado de enviar (o no) el correo: el enlace se entrega siempre aparte. */
export type MailResult = { sent: boolean; error?: string };

const statusOf = (r: db.InviteRow): InviteStatus => (r.accepted_at ? 'accepted' : r.expires_at <= db.now() ? 'expired' : 'pending');

/** Workspaces que siguen existiendo (uno borrado después de invitar simplemente no aparece). */
function accessView(r: db.InviteRow): InviteAccessView[] {
  const out: InviteAccessView[] = [];
  for (const a of db.parseInviteAccess(r.access)) {
    const w = db.getWorkspace(a.workspace_id);
    if (w) out.push({ workspace: w.slug, name: w.name || w.slug, role: a.role });
  }
  return out;
}

export function toInvite(r: db.InviteRow): Invite {
  return {
    id: r.id,
    email: r.email,
    role: r.role,
    access: accessView(r),
    status: statusOf(r),
    invited_by: r.inviter_email ? { email: r.inviter_email, name: r.inviter_name || '' } : null,
    created_at: r.created_at,
    expires_at: r.expires_at,
    accepted_at: r.accepted_at,
  };
}

export function listInvitesFor(user: User): Invite[] {
  adminOnly(user);
  return db.listInvites().map(toInvite);
}

/** [{workspace, role}] → ids. workspace "*" = todos los que existen ahora. Un workspace repetido: gana el último. */
function parseAccess(v: unknown): db.InviteAccess {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 500) throw new DeployError('err.invalidField', { field: 'workspaces' });
  const out = new Map<number, WorkspaceRole>();
  for (const a of v) {
    const ws = a && typeof a === 'object' ? (a as Record<string, unknown>).workspace : undefined;
    const role = a && typeof a === 'object' ? (a as Record<string, unknown>).role : undefined;
    if (typeof role !== 'string' || !(ROLES as string[]).includes(role)) throw new DeployError('err.invalidField', { field: 'role' });
    if (ws === '*') {
      for (const w of db.listWorkspaces()) out.set(w.id, role as WorkspaceRole);
      continue;
    }
    const row = typeof ws === 'string' ? db.getWorkspaceBySlug(ws) : undefined;
    if (!row) throw new DeployError('err.workspaceNotFound', { workspace: String(ws) }, 404);
    out.set(row.id, role as WorkspaceRole);
  }
  return [...out].map(([workspace_id, role]) => ({ workspace_id, role }));
}

const roleName = (locale: Locale, r: WorkspaceRole) => t(locale, `ui.ws.role.${r}`);
const who = (u: { name?: string | null; email: string }) => (u.name || '').trim() || u.email;
const footer = (locale: Locale) => t(locale, 'mail.footer', { app: APP_NAME, url: PUBLIC_URL.replace(/^https?:\/\//, '') });

function inviteMail(locale: Locale, inv: Invite, inviter: User, url: string) {
  const paragraphs = [t(locale, 'mail.invite.body', { inviter: who(inviter), app: APP_NAME })];
  if (inv.role === 'admin') paragraphs.push(t(locale, 'mail.invite.admin'));
  else if (inv.access.length)
    paragraphs.push(t(locale, 'mail.invite.access', { list: inv.access.map((a) => `${a.name} (${roleName(locale, a.role)})`).join(', ') }));
  return renderMail({
    to: inv.email,
    subject: t(locale, 'mail.invite.subject', { inviter: who(inviter), app: APP_NAME }),
    heading: t(locale, 'mail.invite.heading', { app: APP_NAME }),
    paragraphs,
    button: t(locale, 'mail.invite.button'),
    url,
    note: t(locale, 'mail.invite.note', { hours: INVITE_HOURS }),
    footer: footer(locale),
  });
}

/** Envía sin lanzar: el enlace ya existe y se entrega igual; el error va traducido para mostrarlo. */
async function trySend(locale: Locale, build: () => Parameters<typeof sendMail>[0]): Promise<MailResult> {
  try {
    await sendMail(build());
    return { sent: true };
  } catch (e) {
    const err = e as DeployError;
    const reason = err.params?.reason ? String(err.params.reason) : t(locale, err.message);
    console.error('[correo]', reason);
    return { sent: false, error: reason };
  }
}

/** send: undefined = por correo si hay proveedor. */
const wantsMail = (send: unknown) => (send === undefined ? mailEnabled() : send === true);

export type InviteResult =
  | { existing: false; invite: Invite; url: string; mail: MailResult | null }
  | { existing: true; user: User; added: InviteAccessView[] };

/** Invita a `email` (cuenta nueva) o, si ya tiene cuenta, le da directamente el acceso a los workspaces. */
export async function createInviteFor(user: User, b: Record<string, unknown>, locale: Locale): Promise<InviteResult> {
  adminOnly(user);
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new DeployError('err.invalidEmail');
  if (b.admin !== undefined && typeof b.admin !== 'boolean') throw new DeployError('err.invalidField', { field: 'admin' });
  const admin = b.admin === true;
  const access = admin ? [] : parseAccess(b.workspaces);
  if (b.send !== undefined && typeof b.send !== 'boolean') throw new DeployError('err.invalidField', { field: 'send' });

  const existing = db.getUserRowByEmail(email);
  if (existing) {
    // Ya tiene cuenta: no hay enlace; solo se agregan (o cambian) sus membresías
    if (admin || !access.length) throw new DeployError('err.userExists', 409);
    for (const a of access) db.setMember(a.workspace_id, existing.id, a.role);
    const added = access.map((a) => {
      const w = db.getWorkspace(a.workspace_id)!;
      return { workspace: w.slug, name: w.name || w.slug, role: a.role };
    });
    return { existing: true, user: db.getUser(existing.id)!, added };
  }

  const token = newToken();
  db.revokePendingInvites(email);
  const row = db.createInvite({ email, role: admin ? 'admin' : 'user', access, token_hash: sha256(token), invited_by: user.id, expires_at: db.isoAt(INVITE_HOURS * 3600) });
  const invite = toInvite(row);
  const url = inviteUrl(token);
  const mail = wantsMail(b.send) ? await trySend(locale, () => inviteMail(locale, invite, user, url)) : null;
  return { existing: false, invite, url, mail };
}

/** Enlace nuevo con otras 48 h (el anterior deja de servir) y, si se pide, lo vuelve a enviar. */
export async function renewInviteFor(user: User, id: number, b: Record<string, unknown>, locale: Locale): Promise<{ invite: Invite; url: string; mail: MailResult | null }> {
  adminOnly(user);
  const row = Number.isInteger(id) ? db.getInvite(id) : undefined;
  if (!row || row.revoked_at) throw new DeployError('err.inviteNotFound', 404);
  if (row.accepted_at) throw new DeployError('err.inviteAccepted', 409);
  if (b.send !== undefined && typeof b.send !== 'boolean') throw new DeployError('err.invalidField', { field: 'send' });
  const token = newToken();
  db.renewInvite(id, sha256(token), db.isoAt(INVITE_HOURS * 3600));
  const invite = toInvite(db.getInvite(id)!);
  const url = inviteUrl(token);
  const mail = wantsMail(b.send) ? await trySend(locale, () => inviteMail(locale, invite, user, url)) : null;
  return { invite, url, mail };
}

export function revokeInviteFor(user: User, id: number): void {
  adminOnly(user);
  if (!Number.isInteger(id) || !db.revokeInvite(id)) throw new DeployError('err.inviteNotFound', 404);
}

/** Invitación de un enlace: `ok` solo si sigue vigente. La fila se devuelve igual para decir quién invitó. */
export function inviteByToken(token: string): { ok: boolean; invite?: Invite } {
  const row = token ? db.getInviteByToken(sha256(token)) : undefined;
  if (!row) return { ok: false };
  const invite = toInvite(row);
  return { ok: !row.revoked_at && invite.status === 'pending', invite };
}

/** Crea la cuenta de la invitación (un solo uso). pass_hash ya calculado (scrypt es asíncrono). */
export function acceptInviteWith(token: string, name: string, pass_hash: string): User {
  const row = token ? db.getInviteByToken(sha256(token)) : undefined;
  if (!row) throw new DeployError('err.inviteInvalid', 410);
  if (db.getUserRowByEmail(row.email)) throw new DeployError('err.userExists', 409);
  const u = db.acceptInvite(row, { name, pass_hash });
  if (!u) throw new DeployError('err.inviteInvalid', 410);
  return u;
}

// ---------- restablecer contraseña ----------
function resetMail(locale: Locale, u: { email: string }, url: string) {
  return renderMail({
    to: u.email,
    subject: t(locale, 'mail.reset.subject', { app: APP_NAME }),
    heading: t(locale, 'mail.reset.heading'),
    paragraphs: [t(locale, 'mail.reset.body', { email: u.email, app: APP_NAME })],
    button: t(locale, 'mail.reset.button'),
    url,
    note: t(locale, 'mail.reset.note', { minutes: RESET_MINUTES }),
    footer: footer(locale),
  });
}
const userLocale = (u: { locale?: string | null }, fallback: Locale): Locale => (u.locale === 'es' || u.locale === 'en' ? u.locale : fallback);

/** «¿Olvidaste tu contraseña?»: si el email es de una cuenta activa, le envía un enlace. No revela si existe. */
export async function requestPasswordReset(email: string, locale: Locale): Promise<void> {
  const row = EMAIL_RE.test(email) ? db.getUserRowByEmail(email) : undefined;
  if (!row || row.disabled || !mailEnabled()) return;
  const token = newToken();
  db.createPasswordReset(row.id, sha256(token), db.isoAt(RESET_MINUTES * 60));
  await trySend(locale, () => resetMail(userLocale(row, locale), row, resetUrl(token)));
}

/** Admin → Usuarios → «Restablecer contraseña»: enlace para copiar y, si se pide, por correo. */
export async function adminResetLink(user: User, id: number, b: Record<string, unknown>, locale: Locale): Promise<{ url: string; expires_at: string; mail: MailResult | null }> {
  adminOnly(user);
  const row = Number.isInteger(id) ? db.getUserRow(id) : undefined;
  if (!row) throw new DeployError('err.userNotFound', 404);
  if (row.disabled) throw new DeployError('err.userDisabled', 409);
  if (b.send !== undefined && typeof b.send !== 'boolean') throw new DeployError('err.invalidField', { field: 'send' });
  const token = newToken();
  const expires_at = db.isoAt(RESET_MINUTES * 60);
  db.createPasswordReset(row.id, sha256(token), expires_at);
  const url = resetUrl(token);
  const mail = wantsMail(b.send) ? await trySend(locale, () => resetMail(userLocale(row, locale), row, url)) : null;
  return { url, expires_at, mail };
}

export function resetUserByToken(token: string): UserRow | undefined {
  return token ? db.getPasswordResetUser(sha256(token)) : undefined;
}

/** Cambia la contraseña con el enlace (un solo uso) y cierra todas las sesiones de la cuenta. */
export function resetPasswordWith(token: string, pass_hash: string): UserRow {
  const row = resetUserByToken(token);
  if (!row || !db.consumePasswordReset(sha256(token), row.id)) throw new DeployError('err.resetInvalid', 410);
  db.updateUser(row.id, { pass_hash });
  db.deleteUserSessions(row.id);
  return row;
}

/** Correo de prueba (Admin → Correo) a la dirección del admin. */
export async function sendTestMail(user: User, locale: Locale): Promise<void> {
  adminOnly(user);
  const st = mailStatus();
  if (!st.provider) throw new DeployError('err.mailNotConfigured', 409);
  await sendMail(
    renderMail({
      to: user.email,
      subject: t(locale, 'mail.test.subject', { app: APP_NAME }),
      heading: t(locale, 'mail.test.heading'),
      paragraphs: [t(locale, 'mail.test.body', { app: APP_NAME, provider: st.provider === 'resend' ? 'Resend' : 'SMTP' })],
      button: t(locale, 'mail.test.button', { app: APP_NAME }),
      url: PUBLIC_URL,
      note: t(locale, 'mail.test.note'),
      footer: footer(locale),
    }),
  );
}
