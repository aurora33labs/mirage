// Envío de correo (invitaciones, restablecer contraseña, prueba).
// Prioridad: API de Resend (RESEND_API_KEY + MAIL_FROM en el entorno) → SMTP configurado en Admin → Correo.
// Sin ninguno, el panel solo ofrece copiar el enlace. La contraseña SMTP se guarda cifrada (AES-256-GCM con una
// clave derivada de SECRET) y nunca se devuelve al navegador.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import * as db from './db.ts';
import { SECRET } from './auth.ts';
import { APP_NAME } from './config.ts';
import { DeployError } from './deploy.ts';

const env = process.env;
const RESEND_API_KEY = (env.RESEND_API_KEY || '').trim();
const RESEND_API_URL = (env.RESEND_API_URL || 'https://api.resend.com').replace(/\/+$/, '');
const MAIL_FROM = (env.MAIL_FROM || '').trim();

export type SmtpSecurity = 'tls' | 'starttls' | 'none';
export type SmtpConfig = { host: string; port: number; security: SmtpSecurity; user: string; from: string; hasPass: boolean };
export type MailStatus = {
  /** Quién envía ahora: 'resend' (entorno), 'smtp' (panel) o null (solo enlace). */
  provider: 'resend' | 'smtp' | null;
  /** Remitente efectivo. */
  from: string;
  resend: { configured: boolean; from: string };
  smtp: SmtpConfig | null;
  /** La contraseña SMTP guardada no se puede descifrar (cambió SECRET): hay que volver a escribirla. */
  smtpPassUnreadable?: boolean;
};

// ---------- contraseña SMTP cifrada ----------
const KEY = Buffer.from(hkdfSync('sha256', SECRET, 'mirage', 'smtp-password', 32));
function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
}
function unseal(s: string): string | null {
  const [v, iv, tag, ct] = s.split(':');
  if (v !== 'v1' || !iv || !tag || ct === undefined) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const S = { host: 'smtp.host', port: 'smtp.port', security: 'smtp.security', user: 'smtp.user', pass: 'smtp.pass', from: 'smtp.from' } as const;
const isSecurity = (v: unknown): v is SmtpSecurity => v === 'tls' || v === 'starttls' || v === 'none';

function smtpConfig(): (SmtpConfig & { pass: string | null }) | null {
  const host = db.getSetting(S.host);
  if (!host) return null;
  const sec = db.getSetting(S.security);
  const sealed = db.getSetting(S.pass);
  return {
    host,
    port: Number(db.getSetting(S.port)) || 587,
    security: isSecurity(sec) ? sec : 'starttls',
    user: db.getSetting(S.user) || '',
    from: db.getSetting(S.from) || '',
    hasPass: !!sealed,
    pass: sealed ? unseal(sealed) : null,
  };
}

export function mailStatus(): MailStatus {
  const smtp = smtpConfig();
  const pub = smtp ? { host: smtp.host, port: smtp.port, security: smtp.security, user: smtp.user, from: smtp.from, hasPass: smtp.hasPass } : null;
  const provider = RESEND_API_KEY ? 'resend' : smtp ? 'smtp' : null;
  return {
    provider,
    from: provider === 'resend' ? MAIL_FROM : provider === 'smtp' ? smtp!.from : '',
    resend: { configured: !!RESEND_API_KEY, from: MAIL_FROM },
    smtp: pub,
    ...(smtp && smtp.hasPass && smtp.pass === null ? { smtpPassUnreadable: true } : {}),
  };
}
export const mailEnabled = (): boolean => mailStatus().provider !== null;

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+$/;
/** "Nombre <a@b.c>" o "a@b.c". */
const validFrom = (v: string) => {
  const m = /<([^<>]+)>\s*$/.exec(v);
  return EMAIL_RE.test((m ? m[1] : v).trim());
};

/** Guarda la configuración SMTP. host vacío la borra; pass undefined conserva la guardada, '' la borra. */
export function saveSmtp(b: Record<string, unknown>): MailStatus {
  const host = typeof b.host === 'string' ? b.host.trim() : '';
  if (!host) {
    for (const k of Object.values(S)) db.setSetting(k, null);
    return mailStatus();
  }
  if (host.length > 253 || /[\s/]/.test(host)) throw new DeployError('err.invalidField', { field: 'host' });
  const port = Number(b.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new DeployError('err.invalidField', { field: 'port' });
  const security = b.security === undefined ? 'starttls' : b.security;
  if (!isSecurity(security)) throw new DeployError('err.invalidField', { field: 'security' });
  const user = typeof b.user === 'string' ? b.user.trim().slice(0, 254) : '';
  const from = typeof b.from === 'string' ? b.from.trim().slice(0, 254) : '';
  if (!from || !validFrom(from)) throw new DeployError('err.invalidField', { field: 'from' });
  db.setSetting(S.host, host);
  db.setSetting(S.port, String(port));
  db.setSetting(S.security, security);
  db.setSetting(S.user, user || null);
  db.setSetting(S.from, from);
  if (b.pass !== undefined) {
    if (typeof b.pass !== 'string') throw new DeployError('err.invalidField', { field: 'pass' });
    db.setSetting(S.pass, b.pass ? seal(b.pass) : null);
  }
  return mailStatus();
}

export type Mail = { to: string; subject: string; text: string; html: string };

/** Envía un correo con el proveedor activo. Lanza DeployError('err.mailFailed', {reason}) si falla. */
export async function sendMail(m: Mail): Promise<void> {
  const smtp = RESEND_API_KEY ? null : smtpConfig();
  if (!RESEND_API_KEY && !smtp) throw new DeployError('err.mailNotConfigured', 503);
  try {
    await (smtp ? sendSmtp(smtp, m) : sendResend(m));
  } catch (e) {
    noteMail(false);
    throw e;
  }
  noteMail(true);
}

// Resultado del último envío (lo lee /api/aurora/health): fecha y si salió bien; nunca el motivo ni el destinatario
const LAST_MAIL = 'mail.last';
function noteMail(ok: boolean): void {
  try {
    db.setSetting(LAST_MAIL, JSON.stringify({ at: Date.now(), ok }));
  } catch {}
}
export function lastMailResult(): { at: number; ok: boolean } | null {
  try {
    const v = JSON.parse(db.getSetting(LAST_MAIL) || 'null') as { at?: unknown; ok?: unknown } | null;
    return v && typeof v.at === 'number' && typeof v.ok === 'boolean' ? { at: v.at, ok: v.ok } : null;
  } catch {
    return null;
  }
}

async function sendResend(m: Mail): Promise<void> {
  if (!MAIL_FROM) throw new DeployError('err.mailFailed', { reason: 'MAIL_FROM' }, 502);
  let res: Response;
  try {
    res = await fetch(`${RESEND_API_URL}/emails`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: MAIL_FROM, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new DeployError('err.mailFailed', { reason: (e as Error).message || 'network' }, 502);
  }
  if (!res.ok) {
    let reason = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { message?: string };
      if (j?.message) reason = `${j.message} (HTTP ${res.status})`;
    } catch {}
    throw new DeployError('err.mailFailed', { reason }, 502);
  }
}

async function sendSmtp(c: SmtpConfig & { pass: string | null }, m: Mail): Promise<void> {
  const transport = nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.security === 'tls',
    requireTLS: c.security === 'starttls',
    ignoreTLS: c.security === 'none',
    auth: c.user ? { user: c.user, pass: c.pass ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    await transport.sendMail({ from: c.from, to: m.to, subject: m.subject, text: m.text, html: m.html });
  } catch (e) {
    throw new DeployError('err.mailFailed', { reason: (e as Error).message || 'smtp' }, 502);
  } finally {
    transport.close();
  }
}

// ---------- plantilla ----------
const escHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Correo sencillo: título, párrafos, un botón y una nota. Texto plano + HTML con estilos en línea, sin imágenes externas. */
export function renderMail(o: { to: string; subject: string; heading: string; paragraphs: string[]; button: string; url: string; note: string; footer: string }): Mail {
  const text = [o.heading, '', ...o.paragraphs.flatMap((p) => [p, '']), `${o.button}: ${o.url}`, '', o.note, '', '— ' + o.footer].join('\n');
  const p = (s: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#26262a">${escHtml(s)}</p>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(o.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f6;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f6;padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e4e4e8;border-radius:12px">
<tr><td style="padding:28px 28px 8px;font-size:14px;font-weight:600;color:#8a22d0">${escHtml(APP_NAME)}</td></tr>
<tr><td style="padding:8px 28px 4px"><h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#070709">${escHtml(o.heading)}</h1>
${o.paragraphs.map(p).join('\n')}
<p style="margin:22px 0"><a href="${escHtml(o.url)}" style="display:inline-block;background:#a335ee;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:8px">${escHtml(o.button)}</a></p>
<p style="margin:0 0 6px;font-size:13px;line-height:1.5;color:#5d5d63">${escHtml(o.note)}</p>
<p style="margin:0 0 22px;font-size:12px;line-height:1.5;color:#5d5d63;word-break:break-all">${escHtml(o.url)}</p>
</td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid #e4e4e8;font-size:12px;color:#5d5d63">${escHtml(o.footer)}</td></tr>
</table></td></tr></table></body></html>`;
  return { to: o.to, subject: o.subject, text, html };
}
