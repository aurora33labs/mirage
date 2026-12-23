// mirage-admin: CLI de recuperación y mantenimiento. Se ejecuta en el servidor, junto a los datos
// (`node src/admin.ts <comando>`; en Docker: `docker exec <contenedor> mirage-admin <comando>`).
// Funciona con el servidor en marcha: SQLite en modo WAL con busy_timeout (ver db.ts).
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as db from './db.ts';
import { hashPassword, MIN_PASSWORD } from './auth.ts';
import { t as tr, DEFAULT_LOCALE } from './i18n/index.ts';
import type { Locale } from './i18n/index.ts';

/** Idioma como la CLI: MIRAGE_LANG > LC_ALL > LC_MESSAGES > LANG; si no dice es/en, DEFAULT_LOCALE. */
function detectLocale(): Locale {
  const env = process.env;
  const v = [env.MIRAGE_LANG, env.LC_ALL, env.LC_MESSAGES, env.LANG].find((x) => x && !/^(C|POSIX)(\.|$)/i.test(x)) || '';
  if (/^es/i.test(v)) return 'es';
  if (/^en/i.test(v)) return 'en';
  return DEFAULT_LOCALE;
}
const L = detectLocale();
const t = (key: string, params?: Record<string, string | number>) => tr(L, key, params);

class CliError extends Error {}
const fail = (key: string, params?: Record<string, string | number>): never => {
  throw new CliError(t(key, params));
};

/** Separa posicionales de `--password X` / `--password=X`. */
function parseArgs(argv: string[]): { pos: string[]; password?: string } {
  const pos: string[] = [];
  let password: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--password') password = argv[++i] ?? fail('madmin.missingArg', { name: '--password' });
    else if (a.startsWith('--password=')) password = a.slice('--password='.length);
    else pos.push(a);
  }
  return { pos, password };
}

const genPassword = () => randomBytes(18).toString('base64url');

function needEmail(v: string | undefined): string {
  const email = (v || '').trim().toLowerCase();
  if (!email) fail('madmin.missingArg', { name: '<email>' });
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) fail('madmin.invalidEmail');
  return email;
}

function checkPassword(pw: string | undefined): { password: string; generated: boolean } {
  if (pw === undefined) return { password: genPassword(), generated: true };
  if (pw.length < MIN_PASSWORD) fail('madmin.passwordTooShort', { min: MIN_PASSWORD });
  return { password: pw, generated: false };
}

async function resetPassword(args: string[]): Promise<void> {
  const { pos, password: pw } = parseArgs(args);
  const email = needEmail(pos[0]);
  const row = db.getUserRowByEmail(email) ?? fail('madmin.userNotFound', { email });
  const { password, generated } = checkPassword(pw);
  db.updateUser(row.id, { pass_hash: await hashPassword(password) });
  db.deleteUserSessions(row.id);
  console.log(t('madmin.passwordReset', { email: row.email }));
  if (generated) console.log(t('madmin.generated', { password }));
  if (row.disabled) console.log(t('madmin.stillDisabled', { email: row.email }));
}

async function createAdmin(args: string[]): Promise<void> {
  const { pos, password: pw } = parseArgs(args);
  const email = needEmail(pos[0]);
  if (db.getUserRowByEmail(email)) fail('madmin.userExists', { email });
  const { password, generated } = checkPassword(pw);
  db.createUser({ email, name: 'Admin', pass_hash: await hashPassword(password), role: 'admin' });
  console.log(t('madmin.adminCreated', { email }));
  if (generated) console.log(t('madmin.generated', { password }));
}

function enable(args: string[]): void {
  const email = needEmail(parseArgs(args).pos[0]);
  const row = db.getUserRowByEmail(email) ?? fail('madmin.userNotFound', { email });
  if (!row.disabled) {
    console.log(t('madmin.alreadyEnabled', { email: row.email }));
    return;
  }
  db.setUserDisabled(row.id, false);
  console.log(t('madmin.enabled', { email: row.email }));
}

function listUsers(): void {
  const users = db.listUsers();
  if (!users.length) {
    console.log(t('madmin.noUsers'));
    return;
  }
  const rows = [
    ['madmin.col.id', 'madmin.col.email', 'madmin.col.role', 'madmin.col.status', 'madmin.col.created'].map((k) => t(k)),
    ...users.map((u) => [
      String(u.id),
      u.email,
      u.role,
      t(u.disabled ? 'madmin.status.disabled' : 'madmin.status.active'),
      u.created_at,
    ]),
  ];
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  for (const r of rows) console.log(r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd());
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Copia consistente: VACUUM INTO (instantánea de la base aunque el servidor esté escribiendo) + tar.gz de
 *  esa copia, sites/, versions/ (y trash/ si existe) y el secreto. Se escribe en un temporal y se renombra. */
function backup(args: string[]): void {
  const target = parseArgs(args).pos[0] || fail('madmin.missingArg', { name: '<file.tgz>' });
  const out = resolve(target);
  mkdirSync(dirname(out), { recursive: true });
  const stage = mkdtempSync(join(db.TMP_DIR, 'backup-'));
  const partial = `${out}.partial-${process.pid}`;
  try {
    db.db.prepare('VACUUM INTO ?').run(join(stage, 'db.sqlite'));
    const extra = ['sites', 'versions', 'trash', 'secret'].filter((n) => existsSync(join(db.DATA_DIR, n)));
    const r = spawnSync('tar', ['-czf', partial, '-C', stage, 'db.sqlite', '-C', db.DATA_DIR, ...extra], { stdio: ['ignore', 'ignore', 'pipe'] });
    if (r.error || r.status !== 0) throw new Error(r.error?.message || r.stderr.toString().trim() || `tar exit ${r.status}`);
    renameSync(partial, out);
    console.log(t('madmin.backupDone', { file: out, size: fmtSize(statSync(out).size) }));
  } catch (e) {
    rmSync(partial, { force: true });
    fail('madmin.backupFailed', { error: e instanceof Error ? e.message : String(e) });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case 'reset-password':
        await resetPassword(rest);
        break;
      case 'create-admin':
        await createAdmin(rest);
        break;
      case 'enable':
        enable(rest);
        break;
      case 'list-users':
        listUsers();
        break;
      case 'backup':
        backup(rest);
        break;
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        console.log(t('madmin.help'));
        break;
      default:
        console.error(t('madmin.unknownCmd', { cmd }));
        return 2;
    }
    return 0;
  } catch (e) {
    if (e instanceof CliError) {
      console.error(e.message);
      return 1;
    }
    throw e;
  } finally {
    try {
      db.db.close();
    } catch {}
  }
}

process.exitCode = await main(process.argv.slice(2));
