// MCP remoto (Streamable HTTP, modo stateless con respuestas JSON, sin SSE).
// Lo usan clientes que no tienen acceso al disco (claude.ai, móvil): el contenido llega inline.
import type { Context } from 'hono';
import { randomBytes } from 'node:crypto';
import { buildFileMapFromEntries, DeployError, MAX_UPLOAD_MB } from './deploy.ts';
import {
  publishSite,
  updateSite,
  deleteSite,
  listSiteFiles,
  visibleSites,
  siteUrl,
  parseExpiry,
  listSiteVersions,
  rollbackToVersion,
  siteRef,
} from './sites.ts';
import { listWorkspacesFor, createWorkspace, deleteWorkspace, setMemberFor, removeMemberFor, ROLES } from './workspaces.ts';
import { listInvitesFor, createInviteFor, revokeInviteFor } from './invites.ts';
import { getStats } from './stats.ts';
import { listTags, updateTag, parseTagList, NOTE_MAX, MAX_TAGS } from './tags.ts';
import { TAG_COLORS } from './db.ts';
import { PUBLIC_URL } from './auth.ts';
import { VERSION, EXPIRY_OPTIONS, TRASH_DAYS } from './config.ts';
import { extractMarkdownTitle } from './markdown.ts';
import { t, tp, DEFAULT_LOCALE } from './i18n/index.ts';
import type { Locale } from './i18n/index.ts';
import type { User, Site, TokenScope } from './types.ts';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type ToolArgs = Record<string, unknown>;

/** Definición de herramientas en el idioma pedido (nombres y esquemas idénticos en todos los idiomas). */
function buildTools(l: Locale) {
  const slugProp = { type: 'string', description: t(l, 'mcp.prop.slug') };
  // Palabra clave (never|1h|1d|7d|30d) o fecha ISO 8601 futura (≤ 1 año): sin enum para admitir fechas
  const expiresProp = { type: 'string', description: t(l, 'mcp.prop.expiresAny', { list: Object.keys(EXPIRY_OPTIONS).join(', ') }) };
  // Workspace opcional: el sitio vive en /s/<workspace>/<slug>/ (también vale slug "ws/nombre")
  const wsProp = { type: 'string', description: t(l, 'mcp.prop.workspace') };
  const wsRef = { type: 'string', description: t(l, 'mcp.prop.wsRef') };
  const siteSchema = (extra: Record<string, unknown> = {}, required: string[] = []) => ({
    type: 'object',
    properties: { slug: { type: 'string' }, workspace: wsProp, ...extra },
    required: ['slug', ...required],
  });
  const noteProp = { type: 'string', description: t(l, 'mcp.prop.note', { max: NOTE_MAX }) };
  const tagsArr = (key: string) => ({ type: 'array', items: { type: 'string' }, description: t(l, key, { max: MAX_TAGS }) });
  const publishMeta = { tags: tagsArr('mcp.prop.publishTags'), note: noteProp };
  return [
    {
      name: 'publish_html',
      description: t(l, 'mcp.tool.publishHtml', { url: PUBLIC_URL }),
      inputSchema: {
        type: 'object',
        properties: {
          html: { type: 'string', description: t(l, 'mcp.prop.html') },
          slug: slugProp,
          workspace: wsProp,
          title: { type: 'string', description: t(l, 'mcp.prop.htmlTitle') },
          expires: expiresProp,
          ...publishMeta,
        },
        required: ['html'],
      },
    },
    {
      name: 'publish_markdown',
      description: t(l, 'mcp.tool.publishMarkdown', { url: PUBLIC_URL }),
      inputSchema: {
        type: 'object',
        properties: {
          markdown: { type: 'string', description: t(l, 'mcp.prop.markdown') },
          slug: slugProp,
          workspace: wsProp,
          title: { type: 'string', description: t(l, 'mcp.prop.markdownTitle') },
          expires: expiresProp,
          ...publishMeta,
        },
        required: ['markdown'],
      },
    },
    {
      name: 'publish_files',
      description: t(l, 'mcp.tool.publishFiles', { url: PUBLIC_URL, mb: MAX_UPLOAD_MB }),
      inputSchema: {
        type: 'object',
        properties: {
          files: {
            type: 'array',
            description: t(l, 'mcp.prop.files'),
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: t(l, 'mcp.prop.filePath') },
                content: { type: 'string', description: t(l, 'mcp.prop.fileContent') },
                encoding: { type: 'string', enum: ['utf8', 'base64'], description: t(l, 'mcp.prop.fileEncoding') },
              },
              required: ['path', 'content'],
            },
          },
          slug: slugProp,
          workspace: wsProp,
          title: { type: 'string' },
          expires: expiresProp,
          ...publishMeta,
        },
        required: ['files'],
      },
    },
    {
      name: 'list_sites',
      description: t(l, 'mcp.tool.listSites'),
      inputSchema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', description: t(l, 'mcp.prop.workspaceFilter') },
          tag: { type: 'string', description: t(l, 'mcp.prop.tagFilter') },
        },
      },
    },
    {
      name: 'list_files',
      description: t(l, 'mcp.tool.listFiles'),
      inputSchema: siteSchema(),
    },
    {
      name: 'list_versions',
      description: t(l, 'mcp.tool.listVersions'),
      inputSchema: siteSchema(),
    },
    {
      name: 'rollback_site',
      description: t(l, 'mcp.tool.rollbackSite'),
      inputSchema: siteSchema({ n: { type: 'integer', minimum: 1 } }, ['n']),
    },
    {
      name: 'update_site',
      description: t(l, 'mcp.tool.updateSite'),
      inputSchema: siteSchema({
        title: { type: 'string' },
        visibility: { type: 'string', enum: ['public', 'password'] },
        password: { type: 'string' },
        expires: { ...expiresProp, description: t(l, 'mcp.prop.newExpiresAny', { list: Object.keys(EXPIRY_OPTIONS).join(', ') }) },
        new_slug: { type: 'string', description: t(l, 'mcp.prop.newSlug') },
        move_to_workspace: { type: 'string', description: t(l, 'mcp.prop.moveToWorkspace') },
        note: { ...noteProp, description: t(l, 'mcp.prop.noteUpdate', { max: NOTE_MAX }) },
        tags: tagsArr('mcp.prop.tagsSet'),
        add_tags: tagsArr('mcp.prop.addTags'),
        remove_tags: tagsArr('mcp.prop.removeTags'),
      }),
    },
    {
      name: 'list_tags',
      description: t(l, 'mcp.tool.listTags'),
      inputSchema: { type: 'object', properties: { workspace: { type: 'string', description: t(l, 'mcp.prop.tagsWorkspace') } } },
    },
    {
      name: 'update_tag',
      description: t(l, 'mcp.tool.updateTag'),
      inputSchema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', description: t(l, 'mcp.prop.tagsWorkspace') },
          name: { type: 'string', description: t(l, 'mcp.prop.tagName') },
          color: { type: 'string', enum: [...TAG_COLORS] },
          new_name: { type: 'string', description: t(l, 'mcp.prop.tagNewName') },
        },
        required: ['name'],
      },
    },
    {
      name: 'delete_site',
      description: TRASH_DAYS > 0 ? tp(l, 'mcp.tool.deleteSiteTrash', TRASH_DAYS) : t(l, 'mcp.tool.deleteSite'),
      inputSchema: siteSchema(),
    },
    {
      name: 'list_workspaces',
      description: t(l, 'mcp.tool.listWorkspaces'),
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'create_workspace',
      description: t(l, 'mcp.tool.createWorkspace'),
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', description: t(l, 'mcp.prop.wsSlug') }, name: { type: 'string', description: t(l, 'mcp.prop.wsName') }, icon: { type: 'string', description: t(l, 'mcp.prop.wsIcon') } },
        required: ['slug'],
      },
    },
    {
      name: 'set_workspace_member',
      description: t(l, 'mcp.tool.setWorkspaceMember'),
      inputSchema: {
        type: 'object',
        properties: {
          workspace: wsRef,
          email: { type: 'string', description: t(l, 'mcp.prop.memberEmail') },
          role: { type: 'string', enum: ROLES, description: t(l, 'mcp.prop.memberRole') },
        },
        required: ['workspace', 'email', 'role'],
      },
    },
    {
      name: 'remove_workspace_member',
      description: t(l, 'mcp.tool.removeWorkspaceMember'),
      inputSchema: {
        type: 'object',
        properties: { workspace: wsRef, email: { type: 'string', description: t(l, 'mcp.prop.memberEmail') } },
        required: ['workspace', 'email'],
      },
    },
    {
      name: 'delete_workspace',
      description: TRASH_DAYS > 0 ? tp(l, 'mcp.tool.deleteWorkspace', TRASH_DAYS) : t(l, 'mcp.tool.deleteWorkspaceNow'),
      inputSchema: { type: 'object', properties: { workspace: wsRef }, required: ['workspace'] },
    },
    {
      name: 'invite_user',
      description: t(l, 'mcp.tool.inviteUser'),
      inputSchema: {
        type: 'object',
        properties: {
          email: { type: 'string', description: t(l, 'mcp.prop.inviteEmail') },
          workspaces: {
            type: 'array',
            description: t(l, 'mcp.prop.inviteWorkspaces'),
            items: {
              type: 'object',
              properties: { workspace: { type: 'string', description: t(l, 'mcp.prop.inviteWs') }, role: { type: 'string', enum: ROLES, description: t(l, 'mcp.prop.memberRole') } },
              required: ['workspace', 'role'],
            },
          },
          send_email: { type: 'boolean', description: t(l, 'mcp.prop.inviteSend') },
        },
        required: ['email'],
      },
    },
    {
      name: 'list_invites',
      description: t(l, 'mcp.tool.listInvites'),
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'get_stats',
      description: t(l, 'mcp.tool.getStats'),
      inputSchema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', description: t(l, 'mcp.prop.statsWorkspace') },
          site: { type: 'string', description: t(l, 'mcp.prop.statsSite') },
          days: { type: 'number', enum: [30, 90, 365], description: t(l, 'mcp.prop.statsDays') },
        },
      },
    },
    {
      name: 'revoke_invite',
      description: t(l, 'mcp.tool.revokeInvite'),
      inputSchema: { type: 'object', properties: { id: { type: 'number', description: t(l, 'mcp.prop.inviteId') } }, required: ['id'] },
    },
  ];
}

const TOOLS_CACHE = new Map<Locale, ReturnType<typeof buildTools>>();
function toolsFor(l: Locale, scope: TokenScope = 'full') {
  let tools = TOOLS_CACHE.get(l);
  if (!tools) TOOLS_CACHE.set(l, (tools = buildTools(l)));
  return scope === 'publish' ? tools.filter((tl) => !FULL_ONLY_TOOLS.has(tl.name)) : tools;
}

/** Herramientas que un token 'publish' (solo publicar) no puede usar: ni se listan ni se ejecutan. */
const FULL_ONLY_TOOLS = new Set([
  'update_site',
  'update_tag',
  'delete_site',
  'rollback_site',
  'create_workspace',
  'set_workspace_member',
  'remove_workspace_member',
  'delete_workspace',
  'invite_user',
  'list_invites',
  'revoke_invite',
]);

export function slugify(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '');
}

function titleOf(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html.slice(0, 65536));
  return m?.[1].replace(/\s+/g, ' ').trim() || undefined;
}

function pickSlug(args: ToolArgs, fallbackTitle?: string): string {
  if (typeof args.slug === 'string' && args.slug.trim()) return slugify(args.slug);
  const fromTitle = slugify(typeof args.title === 'string' && args.title ? args.title : fallbackTitle || '');
  return fromTitle || `doc-${randomBytes(3).toString('hex')}`;
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** Referencia completa ("nombre" o "ws/nombre") del sitio a publicar: workspace + slug (que puede traer "ws/"). */
function pickRef(args: ToolArgs, fallbackTitle?: string): string {
  let ws = str(args.workspace)?.trim() || undefined;
  let slug = str(args.slug)?.trim();
  const i = slug ? slug.indexOf('/') : -1;
  if (slug && i >= 0) {
    const prefix = slug.slice(0, i);
    if (ws && ws !== '~' && ws !== prefix) throw new DeployError('err.invalidSlug');
    ws = prefix;
    slug = slug.slice(i + 1);
  }
  return siteRef(pickSlug({ ...args, slug }, fallbackTitle), ws);
}
/** Referencia de un sitio existente (slug + workspace opcional). */
const refArg = (args: ToolArgs) => siteRef(str(args.slug)?.trim() || '', str(args.workspace)?.trim() || undefined);
const roleName = (l: Locale, r: string | null) => t(l, `mcp.res.role.${r ?? 'none'}`);

const expLine = (l: Locale, s: Site) => (s.expires_at ? `\n${t(l, 'mcp.res.expiresLine', { date: s.expires_at })}` : '');
const replaced = (l: Locale, created: boolean) => (created ? '' : ` ${t(l, 'mcp.res.replaced')}`);

function siteLine(l: Locale, s: Site): string {
  const exp = s.expires_at
    ? s.expires_at <= new Date().toISOString()
      ? t(l, 'mcp.res.expired')
      : t(l, 'mcp.res.expiresAt', { date: s.expires_at })
    : t(l, 'mcp.res.noExpiry');
  const vis = t(l, s.visibility === 'password' ? 'mcp.res.visPassword' : 'mcp.res.visPublic');
  const ws = s.workspace ? ` · ${t(l, 'mcp.res.inWorkspace', { name: s.workspace.name })}` : '';
  const tags = s.tags.length ? ` · ${s.tags.map((x) => `#${x.name}`).join(' ')}` : '';
  return `- ${s.title} [${vis}] ${siteUrl(s.slug)}${ws} · ${exp} · ${tp(l, 'mcp.res.views', s.views)} · ${tp(l, 'mcp.res.versions', s.versions)}${tags}${noteLine(l, s)}`;
}
/** Nota en una línea (recortada en listas). */
function noteLine(l: Locale, s: Site, max = 160): string {
  if (!s.note) return '';
  const one = s.note.replace(/\s+/g, ' ');
  return `\n  ${t(l, 'mcp.res.note')}: ${one.length > max ? `${one.slice(0, max - 1)}…` : one}`;
}
const tagsLine = (l: Locale, s: Site) => (s.tags.length ? `\n${t(l, 'mcp.res.tags')}: ${s.tags.map((x) => x.name).join(', ')}` : '');
const publishMetaArgs = (args: ToolArgs) => ({ tags: args.tags, note: args.note });

async function callTool(l: Locale, user: User, name: string, args: ToolArgs, scope: TokenScope = 'full'): Promise<string> {
  if (scope === 'publish' && FULL_ONLY_TOOLS.has(name)) throw new DeployError('err.tokenScope', 403);
  switch (name) {
    case 'publish_html': {
      const html = str(args.html);
      if (!html) throw new DeployError('err.missingParam', { name: 'html' });
      const slug = pickRef(args, titleOf(html));
      const files = buildFileMapFromEntries([['index.html', new TextEncoder().encode(html)]]);
      const r = await publishSite(user, slug, files, { title: str(args.title), expires: parseExpiry(args.expires), ...publishMetaArgs(args) });
      return `${t(l, 'mcp.res.published', { url: r.url })}\nslug: ${slug}${replaced(l, r.created)}${expLine(l, r.site)}${tagsLine(l, r.site)}`;
    }
    case 'publish_markdown': {
      const markdown = str(args.markdown);
      if (!markdown) throw new DeployError('err.missingParam', { name: 'markdown' });
      const slug = pickRef(args, extractMarkdownTitle(markdown));
      const files = buildFileMapFromEntries([['index.md', new TextEncoder().encode(markdown)]]);
      const r = await publishSite(user, slug, files, { title: str(args.title), expires: parseExpiry(args.expires), ...publishMetaArgs(args) });
      return `${t(l, 'mcp.res.published', { url: r.url })}\nslug: ${slug}${replaced(l, r.created)}${expLine(l, r.site)}${tagsLine(l, r.site)}`;
    }
    case 'publish_files': {
      if (!Array.isArray(args.files)) throw new DeployError('err.filesMustBeList');
      const entries: [string, Uint8Array][] = args.files.map((f: Record<string, unknown>) => {
        const path = str(f?.path);
        const content = str(f?.content);
        if (!path || content === undefined) throw new DeployError('err.fileNeedsPathContent');
        const data = f.encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
        return [path, new Uint8Array(data.buffer, data.byteOffset, data.byteLength)];
      });
      const files = buildFileMapFromEntries(entries);
      const index = files.get('index.html');
      const slug = pickRef(args, index ? titleOf(Buffer.from(index).toString('utf8')) : undefined);
      const r = await publishSite(user, slug, files, { title: str(args.title), expires: parseExpiry(args.expires), ...publishMetaArgs(args) });
      return `${t(l, 'mcp.res.published', { url: r.url })}\nslug: ${slug} · ${tp(l, 'mcp.res.files', files.size)}${replaced(l, r.created)}${expLine(l, r.site)}${tagsLine(l, r.site)}`;
    }
    case 'list_sites': {
      const ws = str(args.workspace)?.trim() || undefined;
      let sites = visibleSites(user, ws);
      if (args.tag !== undefined && args.tag !== '') {
        const want = parseTagList(args.tag, 'tag').map((x) => x.toLowerCase());
        sites = sites.filter((s) => s.tags.some((x) => want.includes(x.name.toLowerCase())));
        if (!sites.length) return t(l, 'mcp.res.noSitesTagged', { tags: want.join(', ') });
      }
      if (!sites.length) {
        if (ws === '~') return t(l, 'mcp.res.noPersonalSites');
        if (!ws || ws === '*') return t(l, 'mcp.res.noSites');
        // Workspace inexistente o ajeno: el mismo error que el resto de herramientas
        if (!listWorkspacesFor(user).some((w) => w.slug === ws)) throw new DeployError('err.workspaceNotFound', { workspace: ws }, 404);
        return t(l, 'mcp.res.noSitesIn', { workspace: ws });
      }
      return sites.map((s) => siteLine(l, s)).join('\n');
    }
    case 'list_versions': {
      const slug = refArg(args);
      const versions = listSiteVersions(user, slug);
      if (!versions.length) return t(l, 'mcp.res.noVersions', { slug });
      return versions.map((v) => `- n=${v.n} · ${tp(l, 'mcp.res.files', v.files)} · ${v.size} B · ${v.created_at}`).join('\n');
    }
    case 'rollback_site': {
      const slug = refArg(args);
      const n = typeof args.n === 'number' ? args.n : Number(args.n);
      const site = await rollbackToVersion(user, slug, n);
      return t(l, 'mcp.res.rolledBack', { n, slug, url: siteUrl(slug), files: tp(l, 'mcp.res.files', site.files) });
    }
    case 'list_files': {
      const slug = refArg(args);
      const files = await listSiteFiles(user, slug);
      return files.map((f) => `${f.path} (${f.size} B)`).join('\n') || t(l, 'mcp.res.noFiles');
    }
    case 'update_site': {
      const slug = refArg(args);
      const b: Record<string, unknown> = {};
      for (const k of ['title', 'visibility', 'password', 'expires', 'sandbox', 'note', 'tags', 'add_tags', 'remove_tags']) if (args[k] !== undefined) b[k] = args[k];
      if (args.new_slug !== undefined) b.slug = args.new_slug;
      // Mover: slug del workspace destino, o "~" / "" / null = a lo personal
      if (args.move_to_workspace !== undefined) b.workspace = args.move_to_workspace === '~' || args.move_to_workspace === '' ? null : args.move_to_workspace;
      const site = await updateSite(user, slug, b);
      const moved = site.slug !== slug ? `\n${t(l, 'mcp.res.redirects', { old: siteUrl(slug) })}` : '';
      return `${t(l, 'mcp.res.updated', { title: site.title, vis: site.visibility, url: siteUrl(site.slug) })}${expLine(l, site)}${tagsLine(l, site)}${noteLine(l, site, 1000)}${moved}`;
    }
    case 'list_tags': {
      const tags = listTags(user, { workspace: str(args.workspace)?.trim() });
      if (!tags.length) return t(l, 'mcp.res.noTags');
      return tags.map((x) => `- ${x.name} (${x.color}) · ${tp(l, 'mcp.res.sites', x.count)}`).join('\n');
    }
    case 'update_tag': {
      const r = updateTag(user, { workspace: str(args.workspace)?.trim(), name: args.name, color: args.color, new_name: args.new_name });
      return t(l, 'mcp.res.tagUpdated', { name: r.name, color: r.color, sites: tp(l, 'mcp.res.sites', r.sites) });
    }
    case 'delete_site': {
      const slug = refArg(args);
      const { trashDays } = await deleteSite(user, slug);
      return trashDays > 0 ? tp(l, 'mcp.res.trashed', trashDays, { slug }) : t(l, 'mcp.res.deleted', { slug });
    }
    case 'list_workspaces': {
      const list = listWorkspacesFor(user);
      if (!list.length) return t(l, 'mcp.res.noWorkspaces');
      return list
        .map((w) =>
          t(l, 'mcp.res.wsLine', {
            name: w.name,
            slug: w.slug,
            role: roleName(l, w.role),
            sites: tp(l, 'mcp.res.sites', w.sites),
            members: tp(l, 'mcp.res.members', w.members),
            url: `${PUBLIC_URL}/s/${w.slug}/`,
          }),
        )
        .join('\n');
    }
    case 'create_workspace': {
      const w = createWorkspace(user, { slug: str(args.slug)?.trim(), name: args.name, icon: args.icon });
      return t(l, 'mcp.res.wsCreated', { name: w.name, slug: w.slug, url: `${PUBLIC_URL}/s/${w.slug}/` });
    }
    case 'set_workspace_member': {
      const ws = str(args.workspace) || '';
      const email = str(args.email)?.trim();
      if (!email) throw new DeployError('err.missingParam', { name: 'email' });
      const members = setMemberFor(user, ws, { email, role: args.role });
      const list = members.map((m) => `${m.email} (${roleName(l, m.role)})`).join(', ');
      return t(l, 'mcp.res.memberSet', { email, role: roleName(l, String(args.role)), workspace: ws, list });
    }
    case 'remove_workspace_member': {
      const ws = str(args.workspace) || '';
      const email = str(args.email)?.trim();
      if (!email) throw new DeployError('err.missingParam', { name: 'email' });
      removeMemberFor(user, ws, { email });
      return t(l, 'mcp.res.memberRemoved', { email, workspace: ws });
    }
    case 'delete_workspace': {
      const ws = str(args.workspace) || '';
      const { trashed } = await deleteWorkspace(user, ws);
      return tp(l, TRASH_DAYS > 0 ? 'mcp.res.wsDeleted' : 'mcp.res.wsDeletedNow', trashed, { workspace: ws });
    }
    case 'invite_user': {
      const email = str(args.email)?.trim();
      if (!email) throw new DeployError('err.missingParam', { name: 'email' });
      const r = await createInviteFor(user, { email, workspaces: args.workspaces, ...(typeof args.send_email === 'boolean' ? { send: args.send_email } : {}) }, l);
      const list = (a: { name: string; role: string }[]) => a.map((x) => `${x.name} (${roleName(l, x.role)})`).join(', ') || t(l, 'mcp.res.personalOnly');
      if (r.existing) return t(l, 'mcp.res.inviteExisting', { email, list: list(r.added) });
      const mail = !r.mail ? t(l, 'mcp.res.inviteNoMail') : r.mail.sent ? t(l, 'mcp.res.inviteMailed', { email }) : t(l, 'err.mailFailed', { reason: r.mail.error ?? '' });
      return t(l, 'mcp.res.inviteCreated', { email, list: list(r.invite.access), url: r.url, date: r.invite.expires_at, mail });
    }
    case 'list_invites': {
      const list = listInvitesFor(user);
      if (!list.length) return t(l, 'mcp.res.noInvites');
      return list
        .map((i) =>
          t(l, 'mcp.res.inviteLine', {
            id: i.id,
            email: i.email,
            status: t(l, `mcp.res.inviteSt.${i.status}`, { date: i.expires_at }),
            access: i.role === 'admin' ? t(l, 'mcp.res.role.admin') : i.access.map((x) => `${x.name} (${roleName(l, x.role)})`).join(', ') || t(l, 'mcp.res.personalOnly'),
          }),
        )
        .join('\n');
    }
    case 'get_stats': {
      const s = await getStats(user, { workspace: str(args.workspace), site: str(args.site), days: Number(args.days) || undefined });
      return statsText(l, s);
    }
    case 'revoke_invite': {
      const id = Number(args.id);
      revokeInviteFor(user, id);
      return t(l, 'mcp.res.inviteRevoked', { id });
    }
    default:
      throw new DeployError('err.unknownTool', { name });
  }
}

async function handleMessage(l: Locale, user: User, m: Msg, scope: TokenScope = 'full'): Promise<object | null> {
  const id = m.id ?? null;
  const ok = (result: object) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (m.id === undefined) return null; // notificación: sin respuesta

  switch (m.method) {
    case 'initialize': {
      const asked = str(m.params?.protocolVersion);
      return ok({
        protocolVersion: asked && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'mirage', version: VERSION },
        instructions: t(l, 'mcp.instructions', { url: PUBLIC_URL }),
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: toolsFor(l, scope) });
    case 'tools/call': {
      const name = str(m.params?.name) || '';
      const args = (m.params?.arguments as ToolArgs) || {};
      try {
        return ok({ content: [{ type: 'text', text: await callTool(l, user, name, args, scope) }] });
      } catch (e) {
        const msg = e instanceof DeployError ? t(l, e.message, e.params) : t(l, 'err.internal');
        if (!(e instanceof DeployError)) console.error(e);
        return ok({ content: [{ type: 'text', text: `Error: ${msg}` }], isError: true });
      }
    }
    default:
      return fail(-32601, t(l, 'err.methodNotSupported', { method: String(m.method) }));
  }
}

const MAX_BATCH = 20;

export async function handleMcp(c: Context, user: User | undefined): Promise<Response> {
  const l: Locale = c.get('locale') ?? DEFAULT_LOCALE;
  const scope: TokenScope = c.get('tokenScope') === 'publish' ? 'publish' : 'full';
  if (c.req.method !== 'POST') return c.json({ error: t(l, 'err.usePost'), code: 'err.usePost' }, 405, { Allow: 'POST' });
  if (!user) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: t(l, 'err.invalidToken') } }, 401);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: t(l, 'err.invalidJson') } }, 400);
  }
  if (Array.isArray(body)) {
    // En serie y con tope: un batch no debe disparar cientos de deploys en paralelo
    const out = [];
    for (const m of body.slice(0, MAX_BATCH)) {
      const r = await handleMessage(l, user, m as Msg, scope);
      if (r) out.push(r);
    }
    return out.length ? c.json(out) : c.body(null, 202);
  }
  const res = await handleMessage(l, user, body as Msg, scope);
  return res ? c.json(res) : c.body(null, 202);
}

const fmtBytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
};
/** Resumen en texto de getStats (MCP). */
function statsText(l: Locale, s: Awaited<ReturnType<typeof getStats>>): string {
  const sc = s.scope;
  const scope = sc.kind === 'all' || sc.kind === 'personal' ? t(l, `mcp.res.statsScope.${sc.kind}`) : sc.kind === 'site' ? sc.slug! : sc.name!;
  const st = s.storage;
  const p = s.totals.period;
  const lines = [
    t(l, 'mcp.res.statsHead', { scope, days: s.days }),
    t(l, 'mcp.res.statsStorage', {
      used: fmtBytes(st.used),
      quota: st.quota !== null ? t(l, 'mcp.res.statsQuota', { quota: fmtBytes(st.quota), free: fmtBytes(st.available ?? 0) }) : '',
      live: fmtBytes(st.live),
      versions: fmtBytes(st.versions),
      trash: fmtBytes(st.trash),
    }),
  ];
  if ('server' in st && st.server?.limit) lines.push(t(l, 'mcp.res.statsServer', { used: fmtBytes(st.server.used), limit: fmtBytes(st.server.limit) }));
  if ('disk' in st && st.disk) lines.push(t(l, 'mcp.res.statsDisk', { free: fmtBytes(st.disk.free), total: fmtBytes(st.disk.total) }));
  lines.push(t(l, 'mcp.res.statsTotals', { sites: s.totals.sites, create: p.create, publish: p.publish, config: p.config, views: p.views, total: s.totals.views_total }));
  if (s.top.length) {
    lines.push('', t(l, 'mcp.res.statsTop'));
    for (const r of s.top) lines.push(t(l, 'mcp.res.statsTopLine', { site: r.slug, views: r.views, publishes: r.publishes, size: fmtBytes(r.size) }));
  }
  if (s.recent.length) {
    lines.push('', t(l, 'mcp.res.statsRecent'));
    for (const e of s.recent.slice(0, 10)) lines.push(`- ${e.at} ${e.type} ${e.site}${e.actor ? ` (${e.actor.email})` : ''}`);
  }
  return lines.join('\n');
}
