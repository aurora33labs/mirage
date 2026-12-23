#!/usr/bin/env node
// mirage — CLI y servidor MCP para Mirage (hosting propio de páginas instantáneas)
// Cada instancia sirve este archivo en /mirage con DEFAULT_URL apuntando a sí misma.
// Un solo archivo, cero dependencias. Requiere Node >= 20.
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const VERSION = '1.0.0';
const DEFAULT_URL = 'http://localhost:3000';
const CONFIG_DIR = path.join(os.homedir(), '.config', 'mirage');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
// Configuración de cuando la app se llamaba public-docs (pdocs): se lee si no hay una nueva
const LEGACY_CONFIG_FILE = path.join(os.homedir(), '.config', 'public-docs', 'config.json');

class CliError extends Error {
  constructor(msg, code = 1) {
    super(msg);
    this.code = code;
  }
}

// ───────────────────────── idioma (es / en) ─────────────────────────
// MIRAGE_LANG > LC_ALL > LC_MESSAGES > LANG: si empieza con "es" → español; si no, inglés.
// Para agregar un idioma: añade un diccionario con las mismas claves que `en` y ajusta detectLang().

const MESSAGES = {
  en: {
    help: `mirage {version} — publish folders, HTML and Markdown to your Mirage

Usage:
  mirage login [--url URL] [--token TOKEN]   Save URL and token (create one at <url>/settings/tokens)
  mirage logout                              Remove the saved token
  mirage whoami                              Show the current user
  mirage publish <path> [options]            Publish a folder, .zip, .html, .md or any other file
      --slug S        Site slug (default: name of the path)
      --title T       Title
      --password P    Protect the site with a password
      --expires E     Expiry: {expiry}, or a date
                      (ISO 8601, e.g. 2026-12-31 or 2026-12-31T18:00:00Z;
                      at most 1 year). Re-publishing without --expires
                      keeps the current one
      --tag T         Add tag T (repeatable, or "a,b")
      --note N        Internal note (only visible in the panel, API and MCP)
      --open          Open the site in the browser when done
  mirage list [--tag T] [--json]             List your sites (expiry, views, versions, tags)
  mirage tag <slug> [a b …] [--rm T] [--set "a,b"] [--clear]
                                             Show or change a site's tags (a b … are added)
  mirage tags [ls] [--json]                  Tags of the space (-w WS; default: personal)
  mirage tags color <tag> <color>            gray | red | orange | yellow | green | teal | blue | purple
  mirage tags rename <tag> <new>             Rename (merges if <new> exists) in the whole space
  mirage note <slug> ["text"] [--clear]      Show, set or remove a site's internal note
  mirage files <slug>                        List a site's files
  mirage versions <slug> [--json]            List a site's previous versions
  mirage rollback <slug> <n> [-y]            Restore version n (the current one is saved as a version)
  mirage open <slug>                         Open a site in the browser
  mirage pull <slug> [-o dir] [--version n]  Download a site (or version n) into a folder
  mirage rm <slug> [-y]                      Delete a site (it goes to the trash; restore it from the panel)
  mirage workspaces | ws [ls] [--json]       List your workspaces (role, sites, base URL)
  mirage ws members <ws> [--json]            List a workspace's members
  mirage ws create <slug> [--name N] [--icon rocket:violet]  Create a workspace (admin)
  mirage ws add <ws> <email> [--role R]      Add a member or change their role (admin)
                                             R: owner | editor | viewer (default: editor)
  mirage ws rm <ws> <email>                  Remove a member (admin)
  mirage ws delete <ws> [-y]                 Delete a workspace; its sites go to the trash (admin)
  mirage invite <email> [options]            Invite someone (admin): single-use link valid 48 h,
                                             emailed if the instance has email set up
      --ws WS:ROLE    Access to workspace WS (repeatable), e.g. --ws team:editor
      --all-ws ROLE   Access to all current workspaces with ROLE
      --no-email      Don't email it: just print the link
  mirage invites [ls] [--json]               List invitations (admin)
  mirage invites renew <id> [--no-email]     New link (+48 h; the old one stops working)
  mirage invites revoke <id>                 Revoke an invitation
  mirage stats [--ws WS|personal] [--site SLUG] [--days 30|90|365] [--json]
                                             Usage statistics: storage, activity, most active sites
  mirage mcp                                 Start the MCP server (stdio)
  mirage help | --version

Workspaces (shared spaces):
  -w, --workspace WS  publish, list, files, versions, rollback, open, pull and rm
                      act on the sites of workspace WS, served at /s/WS/<slug>/.
                      Also MIRAGE_WORKSPACE. "~" = personal sites only.
                      A slug like WS/name works without -w.

Examples:
  mirage publish ./dist --slug demo --expires 7d
  mirage publish notes.md --title "Meeting notes"
  mirage versions demo && mirage rollback demo 2
  mirage pull demo -o ./demo-backup
  mirage -w team publish ./dist --slug demo     # → /s/team/demo/
  mirage list -w team && mirage versions team/demo

Environment variables: MIRAGE_URL, MIRAGE_TOKEN (take precedence over {config}), MIRAGE_WORKSPACE
Language: MIRAGE_LANG=es|en (default: from LANG)
Claude Code: claude mcp add -s user mirage -- mirage mcp`,
    'err.expires': 'Invalid expiry value: "{v}". Use one of: {list}, or an ISO 8601 date (e.g. 2026-12-31T18:00:00Z).',
    'err.pullExists': 'The folder {dir} already exists and is not empty. Choose another with -o or add --force.',
    'err.zipRead': 'Could not read the downloaded zip: {msg}',
    'err.zipUnsafe': 'Unsafe path in the zip, skipped: {name}',
    'err.slug': 'Invalid slug: "{slug}". Use a-z, 0-9 and hyphens (max 63, starting with a letter or number), optionally prefixed by a workspace: "workspace/slug".',
    'err.zipTooManyFiles': 'Too many files ({n}); ZIP without zip64 allows at most 65535.',
    'err.zipFileTooBig': 'File too large for ZIP without zip64 (>4 GB): {name}',
    'err.zipOver4gb': 'The ZIP exceeds 4 GB; not supported (no zip64).',
    'err.contentOver4gb': 'The content exceeds 4 GB; not supported (no zip64).',
    'err.folderEmpty': 'The folder is empty (or only contains excluded files): {dir}',
    'err.noSession': 'Not logged in. Run `mirage login` or set MIRAGE_TOKEN.',
    'err.connect': 'Could not connect to {url}: {msg}',
    'err.unauthorized': 'Unauthorized (401): {msg}. Check your token with `mirage login`.',
    'err.http': 'Error {status}: {msg}',
    'err.unexpected': 'Unexpected server response ({status}).',
    'err.visibility': 'visibility must be "public" or "password".',
    'err.nothingToUpdate': 'Nothing to update: provide title, visibility, password, new_slug, move_to_workspace, note or tags.',
    'err.pathMissing': 'Path does not exist: {p}',
    'err.fileTooBig': 'File too large (>4 GB).',
    'err.pathUnsupported': 'Unsupported path (neither file nor folder): {p}',
    'err.noSlug': 'Could not derive a slug from the name; pass one with --slug.',
    'err.htmlEmpty': 'The HTML is empty.',
    'err.mdEmpty': 'The Markdown is empty.',
    'err.version': 'Invalid version number: "{n}". See `mirage versions <slug>`.',
    'err.missingValue': 'Missing value for --{k}',
    'err.noToken': 'No token was provided.',
    'err.unknownCommand': 'Unknown command: {cmd}. Use `mirage help`.',
    'err.unexpectedError': 'Unexpected error: {e}',
    'err.missingParam': 'Missing parameter "{name}".',
    'err.paramNotText': 'Parameter "{name}" must be a string.',
    'err.unknownTool': 'Unknown tool: {name}',
    zipDumped: '(debug) ZIP written to {file}',
    browserFail: 'Could not open the browser. Open it manually: {url}',
    'rel.expired': 'expired',
    'rel.m': 'in {n}m',
    'rel.h': 'in {n}h',
    'rel.d': 'in {n}d',
    'kind.folder': 'folder',
    'kind.file': 'file',
    'kind.zip': 'zip',
    'kind.html': 'html',
    'kind.markdown': 'markdown',
    'login.prompt': 'Create a token at {url}/settings/tokens and paste it here.',
    'login.ok': 'Logged in as {email}{admin} at {url}',
    'login.saved': 'Config saved to {file}',
    'logout.none': 'There was no saved session.',
    'logout.ok': 'Token removed from {file}',
    'logout.envWarn': 'Note: MIRAGE_TOKEN/DOCS_TOKEN is still set in the environment.',
    whoami: '{who} · role: {role} · {url}',
    'usage.publish': 'Usage: mirage publish <path> [--slug s] [--title t] [--password p] [--expires 7d] [--open]',
    'usage.versions': 'Usage: mirage versions <slug> [--json]',
    'usage.rollback': 'Usage: mirage rollback <slug> <n> [-y]  (see numbers with `mirage versions <slug>`)',
    'usage.files': 'Usage: mirage files <slug>',
    'usage.rm': 'Usage: mirage rm <slug> [-y]',
    'usage.pull': 'Usage: mirage pull <slug> [-o dir] [--version n] [--force]',
    'pull.ok': 'Downloaded "{slug}"{ver}: {files} ({size}) → {dir}',
    'pull.ver': ' (version {n})',
    'usage.open': 'Usage: mirage open <slug>',
    'files.one': '{n} file',
    'files.other': '{n} files',
    'publish.uploaded': 'Uploaded: {size} — {what}',
    'publish.expires': ' · expires {rel} ({date} UTC)',
    'publish.protected': ' · password protected',
    'publish.site': 'Site "{title}" ({slug}){prot}{exp}',
    'list.empty': "You don't have any published sites yet. Try: mirage publish ./folder",
    'list.headers': ['SLUG', 'TITLE', 'VISIBILITY', 'SANDBOX', 'SIZE', 'UPDATED', 'EXPIRES', 'VIEWS', 'VERS', 'TAGS'],
    'list.noTagged': 'No sites with the tag(s): {tags}',
    'err.siteNotFound': 'Site not found: {slug}',
    'usage.tag': 'Usage: mirage tag <slug> [tag …] [--rm tag] [--set "a,b"] [--clear]',
    'usage.note': 'Usage: mirage note <slug> ["text"] [--clear]',
    'usage.tags': 'Usage: mirage tags [ls] | mirage tags color <tag> <color> | mirage tags rename <tag> <new>',
    'tag.none': '{slug} has no tags.',
    'tag.list': '{slug}: {tags}',
    'tags.none': 'No tags in this space yet. Add them with: mirage tag <slug> <tag>',
    'tags.headers': ['TAG', 'COLOR', 'SITES'],
    'tags.updated': 'Tag {name} ({color}) updated · {sites} site(s) changed',
    'note.none': '{slug} has no note.',
    'note.by': '— {name}, {date}',
    'note.saved': 'Note saved for {slug}.',
    'note.cleared': 'Note removed from {slug}.',
    'mcp.prop.note': 'Internal note (max 1000 characters). Only visible in the panel, API and MCP, never on the published page.',
    'mcp.prop.noteUpdate': 'Replaces the internal note. Empty string removes it.',
    'mcp.prop.publishTags': 'Tags to add to the site (max 10 per site), e.g. ["client-x", "proposal"].',
    'mcp.prop.tagsSet': 'Replaces all the site tags with this list (max 10). [] removes them all.',
    'mcp.prop.addTags': 'Tags to add, keeping the current ones.',
    'mcp.prop.removeTags': 'Tags to remove.',
    'mcp.prop.tagFilter': 'Only sites with this tag (several separated by commas: any of them).',
    'mcp.prop.tagsWorkspace': 'Workspace slug; omit or "personal" for your personal space.',
    'mcp.prop.tagName': 'Current name of the tag.',
    'mcp.prop.tagNewName': 'New name. If another tag already has that name, both are merged.',
    'mcp.tool.listTags': 'Lists the tags used in a space (a workspace or your personal space) with their color and how many sites have each one.',
    'mcp.tool.updateTag': 'Changes the color of a tag or renames it in its whole space. Editors and owners.',
    'mcp.res.tagsLine': '- {name} ({color}) · {count} site(s)',
    'mcp.res.tagsLabel': '\n  Tags: {tags}',
    'mcp.res.noteLabel': '\n  Note: {note}',
    'vis.password': 'password',
    'vis.public': 'public',
    yes: 'yes',
    no: 'no',
    'versions.none': '"{slug}" has no previous versions (they are saved when re-publishing).',
    'versions.headers': ['N', 'DATE', 'SIZE', 'FILES'],
    'rollback.confirm': 'Restore version {v} of "{slug}"? The current version will be saved as another version [y/N]: ',
    'rollback.ok': 'Version {v} restored on "{slug}".',
    cancelled: 'Cancelled.',
    'files.none': 'The site has no files.',
    'files.headers': ['SIZE', 'PATH'],
    'rm.confirm': 'Delete site "{slug}"? It goes to the trash and can be restored from the panel [y/N]: ',
    'rm.ok': 'Site "{slug}" deleted.',
    'rm.trashed': 'Site "{slug}" moved to the trash. You can restore it from the panel for {days} day(s).',
    // MCP stdio
    'mcp.instructions': 'Publishes HTML pages, Markdown, folders or files to Mirage ({url}) and returns the public URL to share. Use publish_html for HTML generated on the fly, publish_markdown for Markdown notes/reports and publish_path for local files or folders. All accept expires (never|1h|1d|7d|30d) for temporary links. Re-publishing a slug saves the previous version: list_versions and rollback_site restore it. To publish to a shared workspace (served at /s/<workspace>/<slug>/), pass workspace; list_workspaces shows the ones you belong to.',
    'mcp.ready': '[mirage mcp] v{version} ready ({url})',
    'mcp.prop.expires': 'Link expiry: never, 1h, 1d, 7d or 30d, or a future ISO 8601 date (at most 1 year), e.g. 2026-12-31T18:00:00Z. When it expires, the URL returns 410 and the site goes to the trash. If omitted: on create the server default is used; on re-publish the current expiry is kept.',
    'mcp.tool.publishPath': 'Publishes to Mirage a local folder (zipped; its home page is index.html, or a rendered index.md/README.md), a .zip file, an .html, an .md (served rendered as HTML) or any other file. If the slug already exists and is yours, its content is replaced and the previous version is saved (see list_versions). Returns the public URL of the site.',
    'mcp.prop.path': "Absolute path, or relative to the MCP server's working directory.",
    'mcp.prop.slugDerived': 'Site identifier in the URL (a-z, 0-9, hyphens, max 63). Defaults to one derived from the file/folder name.',
    'mcp.prop.title': 'Human-readable site title.',
    'mcp.prop.password': 'If set, the site is protected with this password.',
    'mcp.tool.publishHtml': 'Publishes a full HTML document (passed as text) to Mirage and returns its URL. Use it to share reports, pages or prototypes generated on the fly. If no slug is given, it is derived from the HTML <title>. Reusing one of your existing slugs replaces its content.',
    'mcp.prop.html': 'Full HTML document (ideally with <!doctype html> and <title>).',
    'mcp.prop.slug': 'Site identifier in the URL (a-z, 0-9, hyphens, max 63).',
    'mcp.tool.publishMarkdown': 'Publishes a Markdown document (passed as text) to Mirage. The server renders it as a clean HTML page (light/dark theme, table of contents, code highlighting); appending ?raw to the URL shows the original. Ideal for notes, reports, summaries or documentation. If no slug is given, it is derived from the title or the first "# " heading. Reusing one of your slugs replaces the content (the previous version is saved). Returns the URL.',
    'mcp.prop.markdown': 'Markdown content (GitHub Flavored Markdown).',
    'mcp.tool.listVersions': 'Lists the saved previous versions of a site (number n, date, size and files), newest to oldest. Every re-publish saves the previous version; use it before rollback_site.',
    'mcp.prop.siteSlug': 'Site slug.',
    'mcp.tool.rollbackSite': "Restores version n of a site (get n with list_versions). The current content is not lost: it is saved as another version. Confirm with the user if they didn't ask for it explicitly.",
    'mcp.prop.n': 'Version number to restore (from list_versions).',
    'mcp.tool.listSites': "Lists the user's published sites (slug, title, visibility, size, date, expiry, views, versions and URL).",
    'mcp.tool.deleteSite': 'Deletes a published site. It goes to the trash and can be restored from the panel for a few days (7 by default); after that it is gone for good. Confirm with the user before using it.',
    'mcp.prop.deleteSlug': 'Slug of the site to delete.',
    'mcp.tool.updateSite': 'Changes the title, visibility ("public" or "password"), password, internal note or tags of an existing site (tags replaces them all; add_tags/remove_tags change only those). Passing password without visibility protects it with a password.',
    'mcp.prop.newTitle': 'New title.',
    'mcp.prop.visibility': 'public = anyone with the link; password = requires a password.',
    'mcp.prop.newPassword': 'New password (required when switching to "password" if the site had none).',
    'mcp.expiryNote': ' · expires {rel} ({date})',
    'mcp.res.publishedPath': 'Published ✅\n\nURL: {url}\n\nSlug: {slug} · Title: {title} · {count} file(s), {size} uploaded{prot}{exp}',
    'mcp.res.publishedHtml': 'Published ✅\n\nURL: {url}\n\nSlug: {slug} · Title: {title} · {size}{exp}',
    'mcp.res.publishedMd': 'Published ✅\n\nURL: {url}\n\nSlug: {slug} · Title: {title} · {size} · Rendered Markdown (original at {url}?raw){exp}',
    'mcp.res.versionsHeader': '{n} previous version(s) of "{slug}" (newest first):\n\n',
    'mcp.res.versionLine': '- n={n} · {date} UTC · {size} · {files} file(s)',
    'mcp.res.rolledBack': 'Version {n} restored ✅ (the previous one was saved as a version).\n\nURL: {url}',
    'mcp.res.noSites': 'No published sites.',
    'mcp.res.sitesHeader': '{n} site(s):\n\n',
    'mcp.res.siteLine': '- {slug} — "{title}" · {vis} · {size} · {updated} · expires: {exp} · views: {views} · versions: {versions}\n  URL: {url}',
    'mcp.res.visPassword': 'password protected',
    'mcp.res.visPublic': 'public',
    'mcp.res.updated': 'Site updated.\n\nURL: {url}\n\nTitle: {title} · Visibility: {vis}',
    // Workspaces
    'err.wsSlug': 'Invalid workspace: "{ws}". Use a-z, 0-9 and hyphens (max 63), or "~" for your personal sites.',
    'err.role': 'Invalid role: "{role}". Use one of: {list}.',
    'err.notMember': '{email} is not a member of {ws}.',
    'err.needYes': 'This needs confirmation: run it in a terminal or add --yes.',
    // Invitaciones
    'usage.invite': 'Usage: mirage invite <email> [--ws WS:ROLE ...] [--all-ws ROLE] [--no-email]',
    'usage.invites': 'Usage: mirage invites [ls] [--json] | renew <id> [--no-email] | revoke <id>',
    'err.inviteWs': 'Invalid --ws "{v}". Use WORKSPACE:ROLE, e.g. --ws team:editor (role: owner, editor or viewer).',
    'invite.existing': '{email} already had an account: added to {list}.',
    'invite.created': 'Invitation for {email} ({list}). Expires {date}.',
    'invite.mailed': 'Emailed to {email}.',
    'invite.notMailed': 'Not emailed: share the link below.',
    // Estadísticas
    'usage.stats': 'Usage: mirage stats [--ws WS|personal] [--site SLUG] [--days 30|90|365] [--json]',
    'stats.head': 'Statistics · {scope} · last {days} days',
    'stats.scope.all': 'all',
    'stats.scope.personal': 'Personal',
    'stats.storage': 'Storage: {used}{quota} (sites {live}, versions {versions}, trash {trash})',
    'stats.quota': ' of {quota} · {free} available',
    'stats.disk': 'Server disk: {free} free of {total}',
    'stats.server': 'Mirage on the server: {used} of {limit}',
    'stats.totals': 'Active sites: {sites} · New: {create} · Publishes: {publish} · Changes: {config} · Views: {views} ({total} all time)',
    'stats.activity': 'Activity (last 26 weeks, ░▒▓█ = more):',
    'stats.top': 'Most active:',
    'stats.topLine': '- {site}: {views} views, {publishes} publishes, {size}',
    'stats.recent': 'Recent:',
    'mcp.tool.getStats': 'Usage statistics: storage (used, quota, available), activity (new sites, publishes, setting changes, views) for a period, the most active sites and recent activity. Whole account by default, or one workspace, Personal, or one site.',
    'mcp.prop.statsWorkspace': '"all" (default), "personal" or a workspace slug.',
    'mcp.prop.statsSite': 'A site (e.g. "report" or "workspace/report") for that site only.',
    'mcp.prop.statsDays': 'Period in days: 30 (default), 90 or 365.',
    'invite.mailFailed': 'The email could not be sent: {reason}',
    'invite.linkWarn': 'Anyone with this link can create the account (single use):',
    'invite.personalOnly': 'Personal only',
    'invite.empty': 'No invitations.',
    'invite.headers': ['ID', 'EMAIL', 'STATUS', 'ACCESS', 'EXPIRES'],
    'invite.st.pending': 'pending',
    'invite.st.expired': 'expired',
    'invite.st.accepted': 'accepted',
    'invite.revoked': 'Invitation #{id} revoked.',
    'invite.renewed': 'New link for {email} (the previous one no longer works). Expires {date}.',
    'mcp.tool.inviteUser': 'Invites someone by email (admins only). Creates a single-use link valid for 48 hours to create their account, optionally with access to workspaces; it is emailed if the instance has email set up, and the link is always returned so you can share it. If the email already has an account, it is simply added to the workspaces.',
    'mcp.prop.inviteEmail': 'Email of the person to invite.',
    'mcp.prop.inviteWorkspaces': 'Workspaces and role. workspace "*" = all current workspaces. Empty = Personal space only.',
    'mcp.prop.inviteWs': 'Workspace slug, or "*" for all current workspaces.',
    'mcp.prop.inviteSend': 'Send the invitation by email (default: yes if email is configured).',
    'mcp.tool.listInvites': 'Lists invitations from the last 30 days (pending, expired and accepted). Admins only.',
    'mcp.tool.revokeInvite': 'Revokes a pending invitation: its link stops working. Admins only.',
    'mcp.prop.inviteId': 'Invitation id (see list_invites).',
    'usage.ws': 'Usage: mirage ws [ls] | members <ws> | create <slug> [--name N] [--icon I:C] | add <ws> <email> [--role owner|editor|viewer] | rm <ws> <email> | delete <ws> [-y]',
    'list.emptyWs': 'There are no sites in workspace "{ws}" (or you are not a member). See `mirage ws`.',
    'role.owner': 'owner',
    'role.editor': 'editor',
    'role.viewer': 'viewer',
    'role.none': 'admin',
    'ws.empty': 'You are not a member of any workspace. Only an admin can create them and add members.',
    'ws.headers': ['SLUG', 'NAME', 'ROLE', 'SITES', 'MEMBERS', 'URL'],
    'ws.memberHeaders': ['EMAIL', 'NAME', 'ROLE'],
    'ws.noMembers': 'Workspace "{ws}" has no members yet.',
    'ws.created': 'Workspace "{name}" ({slug}) created. Publish to it with: mirage -w {slug} publish <path>',
    'ws.memberSet': '{email} is now {role} of "{ws}".',
    'ws.memberRemoved': '{email} removed from "{ws}".',
    'ws.deleteConfirm': 'Delete workspace "{ws}"? All its sites stop working and go to the trash, and members lose access [y/N]: ',
    'ws.deleted': 'Workspace "{ws}" deleted. {n} site(s) moved to the trash (restorable from the panel for {days} day(s)).',
    'ws.deletedNow': 'Workspace "{ws}" deleted along with {n} site(s).',
    'mcp.prop.workspace': 'Optional workspace (shared space) slug: the site lives at /s/<workspace>/<slug>/ instead of /s/<slug>/. Call list_workspaces to see yours. You can also pass slug as "<workspace>/<slug>". "~" = personal.',
    'mcp.prop.workspaceFilter': 'Optional: only the sites of this workspace (slug). "~" = only your personal sites. Omit it to list everything you can see.',
    'mcp.prop.newSlug': 'New slug (rename). The old URL keeps working: it redirects to the new one.',
    'mcp.prop.moveToWorkspace': 'Move the site to this workspace (slug), or "~" to move it back to your personal sites. The old URL redirects to the new one.',
    'mcp.prop.wsSlug': 'Workspace slug (a-z, 0-9, hyphens; max 63). Its sites are served at /s/<slug>/<site>/.',
    'mcp.prop.wsName': 'Display name (defaults to the slug).',
    'mcp.prop.wsIcon': 'Icon as "<shape>:<color>". Shapes: rocket, book, chart, briefcase, megaphone, code, palette, flask, folder, layers, globe, users, star, camera, cap, heart. Colors: violet, blue, teal, green, amber, orange, rose, slate. Optional (one is picked automatically).',
    'mcp.prop.wsRef': 'Workspace slug (see list_workspaces).',
    'mcp.prop.memberEmail': 'Email of an existing Mirage user.',
    'mcp.prop.memberRole': 'owner = manages and deletes sites; editor = publishes and edits; viewer = read-only.',
    'mcp.tool.listWorkspaces': 'Lists the workspaces (shared spaces) you belong to, with your role, number of sites and base URL. Use the slug as the workspace parameter of the publish and site tools to publish to /s/<workspace>/<slug>/.',
    'mcp.tool.createWorkspace': 'Creates a workspace (shared space whose sites live at /s/<slug>/<site>/). Admins only. Then add members with set_workspace_member.',
    'mcp.tool.setWorkspaceMember': 'Adds an existing user to a workspace, or changes their role (owner, editor, viewer). Admins only.',
    'mcp.tool.removeWorkspaceMember': 'Removes a user from a workspace. Admins only.',
    'mcp.tool.deleteWorkspace': 'Deletes a workspace. Admins only. WARNING: all its sites stop working and go to the trash (restorable as personal sites for a few days), and every member loses access. Confirm with the user first.',
    'mcp.res.inWorkspace': '\n  Workspace: {name}',
    'mcp.res.wsLine': '- {name} ({slug}) · role: {role} · sites: {sites} · members: {members}\n  URL: {url}<slug>/',
    'mcp.res.redirects': '\n\nThe old URL {old} redirects to the new one.',
  },
  es: {
    help: `mirage {version} — publica carpetas, HTML y Markdown en tu Mirage

Uso:
  mirage login [--url URL] [--token TOKEN]   Guarda URL y token (crea uno en <url>/settings/tokens)
  mirage logout                              Borra el token guardado
  mirage whoami                              Muestra el usuario actual
  mirage publish <ruta> [opciones]           Publica una carpeta, .zip, .html, .md u otro archivo
      --slug S        Slug del sitio (por defecto: nombre de la ruta)
      --title T       Título
      --password P    Protege el sitio con contraseña
      --expires E     Caducidad: {expiry}, o una fecha
                      (ISO 8601, p. ej. 2026-12-31 o 2026-12-31T18:00:00Z;
                      máximo 1 año). Al re-publicar sin --expires se
                      conserva la actual
      --tag T         Agrega la etiqueta T (repetible, o "a,b")
      --note N        Nota interna (solo se ve en el panel, la API y el MCP)
      --open          Abre el sitio en el navegador al terminar
  mirage list [--tag T] [--json]             Lista tus sitios (caducidad, vistas, versiones, etiquetas)
  mirage tag <slug> [a b …] [--rm T] [--set "a,b"] [--clear]
                                             Muestra o cambia las etiquetas (a b … se agregan)
  mirage tags [ls] [--json]                  Etiquetas del espacio (-w WS; por defecto: personal)
  mirage tags color <etiqueta> <color>       gray | red | orange | yellow | green | teal | blue | purple
  mirage tags rename <etiqueta> <nueva>      Renombra (fusiona si <nueva> existe) en todo el espacio
  mirage note <slug> ["texto"] [--clear]     Muestra, pone o borra la nota interna de un sitio
  mirage files <slug>                        Lista los archivos de un sitio
  mirage versions <slug> [--json]            Lista las versiones anteriores de un sitio
  mirage rollback <slug> <n> [-y]            Restaura la versión n (la actual se guarda como versión)
  mirage open <slug>                         Abre un sitio en el navegador
  mirage pull <slug> [-o dir] [--version n]  Descarga un sitio (o la versión n) a una carpeta
  mirage rm <slug> [-y]                      Elimina un sitio (va a la papelera; se restaura desde el panel)
  mirage workspaces | ws [ls] [--json]       Lista tus workspaces (rol, sitios, URL base)
  mirage ws members <ws> [--json]            Lista los miembros de un workspace
  mirage ws create <slug> [--name N] [--icon rocket:violet]  Crea un workspace (admin)
  mirage ws add <ws> <email> [--role R]      Agrega un miembro o cambia su rol (admin)
                                             R: owner | editor | viewer (por defecto: editor)
  mirage ws rm <ws> <email>                  Quita a un miembro (admin)
  mirage ws delete <ws> [-y]                 Borra un workspace; sus sitios van a la papelera (admin)
  mirage invite <email> [opciones]           Invita a alguien (admin): enlace de un solo uso válido
                                             48 h, enviado por correo si la instancia lo tiene
      --ws WS:ROL     Acceso al workspace WS (se puede repetir), p. ej. --ws equipo:editor
      --all-ws ROL    Acceso a todos los workspaces actuales con ROL
      --no-email      No enviarlo por correo: solo mostrar el enlace
  mirage invites [ls] [--json]               Lista las invitaciones (admin)
  mirage invites renew <id> [--no-email]     Enlace nuevo (+48 h; el anterior deja de servir)
  mirage invites revoke <id>                 Revoca una invitación
  mirage stats [--ws WS|personal] [--site SLUG] [--days 30|90|365] [--json]
                                             Estadísticas: almacenamiento, actividad, sitios más activos
  mirage mcp                                 Inicia el servidor MCP (stdio)
  mirage help | --version

Workspaces (espacios compartidos):
  -w, --workspace WS  publish, list, files, versions, rollback, open, pull y rm
                      trabajan con los sitios del workspace WS, servidos en
                      /s/WS/<slug>/. También MIRAGE_WORKSPACE. "~" = solo
                      sitios personales. Un slug como WS/nombre funciona sin -w.

Ejemplos:
  mirage publish ./dist --slug demo --expires 7d
  mirage publish notas.md --title "Notas de la reunión"
  mirage versions demo && mirage rollback demo 2
  mirage pull demo -o ./respaldo-demo
  mirage -w equipo publish ./dist --slug demo   # → /s/equipo/demo/
  mirage list -w equipo && mirage versions equipo/demo

Variables de entorno: MIRAGE_URL, MIRAGE_TOKEN (tienen prioridad sobre {config}), MIRAGE_WORKSPACE
Idioma: MIRAGE_LANG=es|en (por defecto, el de LANG)
Claude Code: claude mcp add -s user mirage -- mirage mcp`,
    'err.expires': 'Valor de expiración inválido: "{v}". Usa uno de: {list}, o una fecha ISO 8601 (p. ej. 2026-12-31T18:00:00Z).',
    'err.pullExists': 'La carpeta {dir} ya existe y no está vacía. Elige otra con -o o agrega --force.',
    'err.zipRead': 'No se pudo leer el zip descargado: {msg}',
    'err.zipUnsafe': 'Ruta insegura en el zip, se omite: {name}',
    'err.slug': 'Slug inválido: "{slug}". Usa a-z, 0-9 y guiones (máx 63, empieza con letra o número), opcionalmente con el workspace delante: "workspace/slug".',
    'err.zipTooManyFiles': 'Demasiados archivos ({n}); el formato ZIP sin zip64 admite máx 65535.',
    'err.zipFileTooBig': 'Archivo demasiado grande para ZIP sin zip64 (>4 GB): {name}',
    'err.zipOver4gb': 'El ZIP supera 4 GB; no se admite (sin zip64).',
    'err.contentOver4gb': 'El contenido supera 4 GB; no se admite (sin zip64).',
    'err.folderEmpty': 'La carpeta está vacía (o solo contiene archivos excluidos): {dir}',
    'err.noSession': 'No hay sesión. Ejecuta `mirage login` o define MIRAGE_TOKEN.',
    'err.connect': 'No se pudo conectar con {url}: {msg}',
    'err.unauthorized': 'No autorizado (401): {msg}. Revisa tu token con `mirage login`.',
    'err.http': 'Error {status}: {msg}',
    'err.unexpected': 'Respuesta inesperada del servidor ({status}).',
    'err.visibility': 'visibility debe ser "public" o "password".',
    'err.nothingToUpdate': 'Nada que actualizar: indica title, visibility, password, new_slug, move_to_workspace, note o tags.',
    'err.pathMissing': 'No existe la ruta: {p}',
    'err.fileTooBig': 'Archivo demasiado grande (>4 GB).',
    'err.pathUnsupported': 'Ruta no soportada (ni archivo ni carpeta): {p}',
    'err.noSlug': 'No se pudo derivar un slug del nombre; indica uno con --slug.',
    'err.htmlEmpty': 'El HTML está vacío.',
    'err.mdEmpty': 'El Markdown está vacío.',
    'err.version': 'Número de versión inválido: "{n}". Consulta `mirage versions <slug>`.',
    'err.missingValue': 'Falta el valor de --{k}',
    'err.noToken': 'No se proporcionó ningún token.',
    'err.unknownCommand': 'Comando desconocido: {cmd}. Usa `mirage help`.',
    'err.unexpectedError': 'Error inesperado: {e}',
    'err.missingParam': 'Falta el parámetro "{name}".',
    'err.paramNotText': 'El parámetro "{name}" debe ser texto.',
    'err.unknownTool': 'Herramienta desconocida: {name}',
    zipDumped: '(depuración) ZIP volcado en {file}',
    browserFail: 'No se pudo abrir el navegador. Abre manualmente: {url}',
    'rel.expired': 'expirado',
    'rel.m': 'en {n}m',
    'rel.h': 'en {n}h',
    'rel.d': 'en {n}d',
    'kind.folder': 'carpeta',
    'kind.file': 'archivo',
    'kind.zip': 'zip',
    'kind.html': 'html',
    'kind.markdown': 'markdown',
    'login.prompt': 'Crea un token en {url}/settings/tokens y pégalo aquí.',
    'login.ok': 'Sesión iniciada como {email}{admin} en {url}',
    'login.saved': 'Configuración guardada en {file}',
    'logout.none': 'No había ninguna sesión guardada.',
    'logout.ok': 'Token eliminado de {file}',
    'logout.envWarn': 'Aviso: MIRAGE_TOKEN/DOCS_TOKEN sigue definido en el entorno.',
    whoami: '{who} · rol: {role} · {url}',
    'usage.publish': 'Uso: mirage publish <ruta> [--slug s] [--title t] [--password p] [--expires 7d] [--open]',
    'usage.versions': 'Uso: mirage versions <slug> [--json]',
    'usage.rollback': 'Uso: mirage rollback <slug> <n> [-y]  (ver números con `mirage versions <slug>`)',
    'usage.files': 'Uso: mirage files <slug>',
    'usage.rm': 'Uso: mirage rm <slug> [-y]',
    'usage.pull': 'Uso: mirage pull <slug> [-o carpeta] [--version n] [--force]',
    'pull.ok': '"{slug}" descargado{ver}: {files} ({size}) → {dir}',
    'pull.ver': ' (versión {n})',
    'usage.open': 'Uso: mirage open <slug>',
    'files.one': '{n} archivo',
    'files.other': '{n} archivos',
    'publish.uploaded': 'Subido: {size} — {what}',
    'publish.expires': ' · expira {rel} ({date} UTC)',
    'publish.protected': ' · protegido con contraseña',
    'publish.site': 'Sitio "{title}" ({slug}){prot}{exp}',
    'list.empty': 'No tienes sitios publicados todavía. Prueba: mirage publish ./carpeta',
    'list.headers': ['SLUG', 'TÍTULO', 'VISIBILIDAD', 'SANDBOX', 'TAMAÑO', 'ACTUALIZADO', 'EXPIRA', 'VISTAS', 'VERS', 'ETIQUETAS'],
    'list.noTagged': 'Ningún sitio con la(s) etiqueta(s): {tags}',
    'err.siteNotFound': 'No se encontró el sitio: {slug}',
    'usage.tag': 'Uso: mirage tag <slug> [etiqueta …] [--rm etiqueta] [--set "a,b"] [--clear]',
    'usage.note': 'Uso: mirage note <slug> ["texto"] [--clear]',
    'usage.tags': 'Uso: mirage tags [ls] | mirage tags color <etiqueta> <color> | mirage tags rename <etiqueta> <nueva>',
    'tag.none': '{slug} no tiene etiquetas.',
    'tag.list': '{slug}: {tags}',
    'tags.none': 'Aún no hay etiquetas en este espacio. Agrégalas con: mirage tag <slug> <etiqueta>',
    'tags.headers': ['ETIQUETA', 'COLOR', 'SITIOS'],
    'tags.updated': 'Etiqueta {name} ({color}) actualizada · {sites} sitio(s) cambiaron',
    'note.none': '{slug} no tiene nota.',
    'note.by': '— {name}, {date}',
    'note.saved': 'Nota guardada en {slug}.',
    'note.cleared': 'Nota borrada de {slug}.',
    'mcp.prop.note': 'Nota interna (máx. 1000 caracteres). Solo se ve en el panel, la API y el MCP, nunca en la página publicada.',
    'mcp.prop.noteUpdate': 'Reemplaza la nota interna. Cadena vacía la borra.',
    'mcp.prop.publishTags': 'Etiquetas para el sitio (máx. 10 por sitio), p. ej. ["cliente-x", "propuesta"].',
    'mcp.prop.tagsSet': 'Reemplaza todas las etiquetas del sitio por esta lista (máx. 10). [] las quita todas.',
    'mcp.prop.addTags': 'Etiquetas a agregar, conservando las actuales.',
    'mcp.prop.removeTags': 'Etiquetas a quitar.',
    'mcp.prop.tagFilter': 'Solo sitios con esta etiqueta (varias separadas por comas: cualquiera de ellas).',
    'mcp.prop.tagsWorkspace': 'Slug del workspace; omítelo o usa "personal" para tu espacio personal.',
    'mcp.prop.tagName': 'Nombre actual de la etiqueta.',
    'mcp.prop.tagNewName': 'Nombre nuevo. Si otra etiqueta ya se llama así, se fusionan.',
    'mcp.tool.listTags': 'Lista las etiquetas usadas en un espacio (un workspace o tu espacio personal) con su color y cuántos sitios la llevan.',
    'mcp.tool.updateTag': 'Cambia el color de una etiqueta o la renombra en todo su espacio. Editores y dueños.',
    'mcp.res.tagsLine': '- {name} ({color}) · {count} sitio(s)',
    'mcp.res.tagsLabel': '\n  Etiquetas: {tags}',
    'mcp.res.noteLabel': '\n  Nota: {note}',
    'vis.password': 'contraseña',
    'vis.public': 'pública',
    yes: 'sí',
    no: 'no',
    'versions.none': '"{slug}" no tiene versiones anteriores (se guardan al re-publicar).',
    'versions.headers': ['N', 'FECHA', 'TAMAÑO', 'ARCHIVOS'],
    'rollback.confirm': '¿Restaurar la versión {v} de "{slug}"? La versión actual se guardará como una versión más [s/N]: ',
    'rollback.ok': 'Versión {v} restaurada en "{slug}".',
    cancelled: 'Cancelado.',
    'files.none': 'El sitio no tiene archivos.',
    'files.headers': ['TAMAÑO', 'RUTA'],
    'rm.confirm': '¿Eliminar el sitio "{slug}"? Irá a la papelera y se puede restaurar desde el panel [s/N]: ',
    'rm.ok': 'Sitio "{slug}" eliminado.',
    'rm.trashed': 'Sitio "{slug}" movido a la papelera. Puedes restaurarlo desde el panel durante {days} día(s).',
    // MCP stdio
    'mcp.instructions': 'Publica páginas HTML, Markdown, carpetas o archivos en Mirage ({url}) y devuelve la URL pública para compartir. Usa publish_html para HTML generado al vuelo, publish_markdown para notas/informes en Markdown y publish_path para archivos o carpetas locales. Todas aceptan expires (never|1h|1d|7d|30d) para enlaces temporales. Re-publicar un slug guarda la versión anterior: list_versions y rollback_site la restauran. Para publicar en un workspace compartido (se sirve en /s/<workspace>/<slug>/), pasa workspace; list_workspaces muestra a cuáles perteneces.',
    'mcp.ready': '[mirage mcp] v{version} listo ({url})',
    'mcp.prop.expires': 'Caducidad del enlace: never, 1h, 1d, 7d o 30d, o una fecha ISO 8601 futura (máximo 1 año), p. ej. 2026-12-31T18:00:00Z. Al expirar, la URL responde 410 y el sitio pasa a la papelera. Si se omite: al crear se usa el valor por defecto del servidor; al re-publicar se conserva la caducidad actual.',
    'mcp.tool.publishPath': 'Publica en Mirage una carpeta local (se comprime en zip; su portada es index.html, o index.md/README.md renderizado), un archivo .zip, un .html, un .md (se sirve renderizado como HTML) u otro archivo. Si el slug ya existe y es tuyo, se reemplaza el contenido y la versión anterior se guarda (ver list_versions). Devuelve la URL pública del sitio.',
    'mcp.prop.path': 'Ruta absoluta o relativa al directorio de trabajo del servidor MCP.',
    'mcp.prop.slugDerived': 'Identificador del sitio en la URL (a-z, 0-9, guiones, máx 63). Por defecto se deriva del nombre del archivo/carpeta.',
    'mcp.prop.title': 'Título legible del sitio.',
    'mcp.prop.password': 'Si se indica, el sitio queda protegido con esta contraseña.',
    'mcp.tool.publishHtml': 'Publica un documento HTML completo (pasado como texto) en Mirage y devuelve su URL. Úsalo para compartir informes, páginas o prototipos generados al vuelo. Si no se da slug, se deriva del <title> del HTML. Reutilizar un slug existente propio reemplaza su contenido.',
    'mcp.prop.html': 'Documento HTML completo (idealmente con <!doctype html> y <title>).',
    'mcp.prop.slug': 'Identificador del sitio en la URL (a-z, 0-9, guiones, máx 63).',
    'mcp.tool.publishMarkdown': 'Publica un documento Markdown (pasado como texto) en Mirage. El servidor lo renderiza como una página HTML limpia (tema claro/oscuro, tabla de contenido, resaltado de código); añadiendo ?raw a la URL se ve el original. Ideal para notas, informes, resúmenes o documentación. Si no se da slug, se deriva del título o del primer encabezado "# ". Reutilizar un slug propio reemplaza el contenido (la versión anterior se guarda). Devuelve la URL.',
    'mcp.prop.markdown': 'Contenido Markdown (GitHub Flavored Markdown).',
    'mcp.tool.listVersions': 'Lista las versiones anteriores guardadas de un sitio (número n, fecha, tamaño y archivos), de la más reciente a la más antigua. Cada re-publicación guarda la versión previa; úsalo antes de rollback_site.',
    'mcp.prop.siteSlug': 'Slug del sitio.',
    'mcp.tool.rollbackSite': 'Restaura la versión n de un sitio (obtén n con list_versions). El contenido actual no se pierde: se guarda como una versión más. Confirma con el usuario si no lo pidió explícitamente.',
    'mcp.prop.n': 'Número de versión a restaurar (de list_versions).',
    'mcp.tool.listSites': 'Lista los sitios publicados del usuario (slug, título, visibilidad, tamaño, fecha, caducidad, vistas, versiones y URL).',
    'mcp.tool.deleteSite': 'Elimina un sitio publicado. Va a la papelera y se puede restaurar desde el panel durante unos días (7 por defecto); después se borra para siempre. Confirma con el usuario antes de usarlo.',
    'mcp.prop.deleteSlug': 'Slug del sitio a eliminar.',
    'mcp.tool.updateSite': 'Cambia el título, la visibilidad ("public" o "password"), la contraseña, la nota interna o las etiquetas de un sitio existente (tags reemplaza todas; add_tags/remove_tags cambian solo esas). Indicar password sin visibility lo protege con contraseña.',
    'mcp.prop.newTitle': 'Nuevo título.',
    'mcp.prop.visibility': 'public = cualquiera con el enlace; password = requiere contraseña.',
    'mcp.prop.newPassword': 'Nueva contraseña (necesaria al pasar a "password" si el sitio no tenía una).',
    'mcp.expiryNote': ' · expira {rel} ({date})',
    'mcp.res.publishedPath': 'Publicado ✅\n\nURL: {url}\n\nSlug: {slug} · Título: {title} · {count} archivo(s), {size} subidos{prot}{exp}',
    'mcp.res.publishedHtml': 'Publicado ✅\n\nURL: {url}\n\nSlug: {slug} · Título: {title} · {size}{exp}',
    'mcp.res.publishedMd': 'Publicado ✅\n\nURL: {url}\n\nSlug: {slug} · Título: {title} · {size} · Markdown renderizado (original en {url}?raw){exp}',
    'mcp.res.versionsHeader': '{n} versión(es) anterior(es) de "{slug}" (más reciente primero):\n\n',
    'mcp.res.versionLine': '- n={n} · {date} UTC · {size} · {files} archivo(s)',
    'mcp.res.rolledBack': 'Versión {n} restaurada ✅ (la anterior quedó guardada como versión).\n\nURL: {url}',
    'mcp.res.noSites': 'No hay sitios publicados.',
    'mcp.res.sitesHeader': '{n} sitio(s):\n\n',
    'mcp.res.siteLine': '- {slug} — "{title}" · {vis} · {size} · {updated} · expira: {exp} · vistas: {views} · versiones: {versions}\n  URL: {url}',
    'mcp.res.visPassword': 'con contraseña',
    'mcp.res.visPublic': 'público',
    'mcp.res.updated': 'Sitio actualizado.\n\nURL: {url}\n\nTítulo: {title} · Visibilidad: {vis}',
    // Workspaces
    'err.wsSlug': 'Workspace inválido: "{ws}". Usa a-z, 0-9 y guiones (máx 63), o "~" para tus sitios personales.',
    'err.role': 'Rol inválido: "{role}". Usa uno de: {list}.',
    'err.notMember': '{email} no es miembro de {ws}.',
    'err.needYes': 'Esto requiere confirmación: ejecútalo en una terminal o agrega --yes.',
    // Invitaciones
    'usage.invite': 'Uso: mirage invite <email> [--ws WS:ROL ...] [--all-ws ROL] [--no-email]',
    'usage.invites': 'Uso: mirage invites [ls] [--json] | renew <id> [--no-email] | revoke <id>',
    'err.inviteWs': '--ws "{v}" no es válido. Usa WORKSPACE:ROL, p. ej. --ws equipo:editor (rol: owner, editor o viewer).',
    'invite.existing': '{email} ya tenía cuenta: se agregó a {list}.',
    'invite.created': 'Invitación para {email} ({list}). Caduca {date}.',
    'invite.mailed': 'Enviada por correo a {email}.',
    'invite.notMailed': 'No se envió por correo: comparte el enlace de abajo.',
    // Estadísticas
    'usage.stats': 'Uso: mirage stats [--ws WS|personal] [--site SLUG] [--days 30|90|365] [--json]',
    'stats.head': 'Estadísticas · {scope} · últimos {days} días',
    'stats.scope.all': 'todo',
    'stats.scope.personal': 'Personal',
    'stats.storage': 'Almacenamiento: {used}{quota} (sitios {live}, versiones {versions}, papelera {trash})',
    'stats.quota': ' de {quota} · {free} disponibles',
    'stats.disk': 'Disco del servidor: {free} libres de {total}',
    'stats.server': 'Mirage en el servidor: {used} de {limit}',
    'stats.totals': 'Sitios activos: {sites} · Nuevos: {create} · Publicaciones: {publish} · Cambios: {config} · Vistas: {views} ({total} en total)',
    'stats.activity': 'Actividad (últimas 26 semanas, ░▒▓█ = más):',
    'stats.top': 'Más activos:',
    'stats.topLine': '- {site}: {views} vistas, {publishes} publicaciones, {size}',
    'stats.recent': 'Reciente:',
    'mcp.tool.getStats': 'Estadísticas de uso: almacenamiento (usado, cuota, disponible), actividad (sitios nuevos, publicaciones, cambios de configuración, vistas) de un periodo, los sitios más activos y la actividad reciente. Por defecto toda la cuenta, o un workspace, Personal o un sitio.',
    'mcp.prop.statsWorkspace': '"all" (por defecto), "personal" o el slug de un workspace.',
    'mcp.prop.statsSite': 'Un sitio (p. ej. "reporte" o "workspace/reporte") para ver solo ese sitio.',
    'mcp.prop.statsDays': 'Periodo en días: 30 (por defecto), 90 o 365.',
    'invite.mailFailed': 'No se pudo enviar el correo: {reason}',
    'invite.linkWarn': 'Quien tenga este enlace puede crear la cuenta (un solo uso):',
    'invite.personalOnly': 'Solo Personal',
    'invite.empty': 'No hay invitaciones.',
    'invite.headers': ['ID', 'CORREO', 'ESTADO', 'ACCESO', 'CADUCA'],
    'invite.st.pending': 'pendiente',
    'invite.st.expired': 'caducada',
    'invite.st.accepted': 'aceptada',
    'invite.revoked': 'Invitación #{id} revocada.',
    'invite.renewed': 'Enlace nuevo para {email} (el anterior ya no funciona). Caduca {date}.',
    'mcp.tool.inviteUser': 'Invita a alguien por correo (solo admin). Crea un enlace de un solo uso válido 48 horas para crear su cuenta, opcionalmente con acceso a workspaces; se envía por correo si la instancia lo tiene configurado y el enlace se devuelve siempre para compartirlo. Si el correo ya tiene cuenta, solo se le agrega a los workspaces.',
    'mcp.prop.inviteEmail': 'Correo de la persona a invitar.',
    'mcp.prop.inviteWorkspaces': 'Workspaces y rol. workspace "*" = todos los workspaces actuales. Vacío = solo el espacio Personal.',
    'mcp.prop.inviteWs': 'Slug del workspace, o "*" para todos los actuales.',
    'mcp.prop.inviteSend': 'Enviar la invitación por correo (por defecto: sí, si el correo está configurado).',
    'mcp.tool.listInvites': 'Lista las invitaciones de los últimos 30 días (pendientes, caducadas y aceptadas). Solo admin.',
    'mcp.tool.revokeInvite': 'Revoca una invitación pendiente: su enlace deja de funcionar. Solo admin.',
    'mcp.prop.inviteId': 'Id de la invitación (ver list_invites).',
    'usage.ws': 'Uso: mirage ws [ls] | members <ws> | create <slug> [--name N] [--icon I:C] | add <ws> <email> [--role owner|editor|viewer] | rm <ws> <email> | delete <ws> [-y]',
    'list.emptyWs': 'No hay sitios en el workspace "{ws}" (o no eres miembro). Consulta `mirage ws`.',
    'role.owner': 'dueño',
    'role.editor': 'editor',
    'role.viewer': 'lector',
    'role.none': 'admin',
    'ws.empty': 'No perteneces a ningún workspace. Solo un admin puede crearlos y agregar miembros.',
    'ws.headers': ['SLUG', 'NOMBRE', 'ROL', 'SITIOS', 'MIEMBROS', 'URL'],
    'ws.memberHeaders': ['EMAIL', 'NOMBRE', 'ROL'],
    'ws.noMembers': 'El workspace "{ws}" todavía no tiene miembros.',
    'ws.created': 'Workspace "{name}" ({slug}) creado. Publica en él con: mirage -w {slug} publish <ruta>',
    'ws.memberSet': '{email} ahora es {role} de "{ws}".',
    'ws.memberRemoved': '{email} ya no es miembro de "{ws}".',
    'ws.deleteConfirm': '¿Borrar el workspace "{ws}"? Todos sus sitios dejan de funcionar y van a la papelera, y los miembros pierden el acceso [s/N]: ',
    'ws.deleted': 'Workspace "{ws}" borrado. {n} sitio(s) se movieron a la papelera (se pueden restaurar desde el panel durante {days} día(s)).',
    'ws.deletedNow': 'Workspace "{ws}" borrado junto con {n} sitio(s).',
    'mcp.prop.workspace': 'Slug opcional de un workspace (espacio compartido): el sitio vive en /s/<workspace>/<slug>/ en lugar de /s/<slug>/. Llama a list_workspaces para ver los tuyos. También puedes pasar slug como "<workspace>/<slug>". "~" = personal.',
    'mcp.prop.workspaceFilter': 'Opcional: solo los sitios de este workspace (slug). "~" = solo tus sitios personales. Omítelo para listar todo lo que puedes ver.',
    'mcp.prop.newSlug': 'Nuevo slug (renombrar). La URL anterior sigue funcionando: redirige a la nueva.',
    'mcp.prop.moveToWorkspace': 'Mueve el sitio a este workspace (slug), o "~" para regresarlo a tus sitios personales. La URL anterior redirige a la nueva.',
    'mcp.prop.wsSlug': 'Slug del workspace (a-z, 0-9, guiones; máx 63). Sus sitios se sirven en /s/<slug>/<sitio>/.',
    'mcp.prop.wsName': 'Nombre visible (por defecto, el slug).',
    'mcp.prop.wsIcon': 'Icono como "<figura>:<color>". Figuras: rocket, book, chart, briefcase, megaphone, code, palette, flask, folder, layers, globe, users, star, camera, cap, heart. Colores: violet, blue, teal, green, amber, orange, rose, slate. Opcional (si no, se elige uno automático).',
    'mcp.prop.wsRef': 'Slug del workspace (ver list_workspaces).',
    'mcp.prop.memberEmail': 'Email de un usuario existente de Mirage.',
    'mcp.prop.memberRole': 'owner = administra y borra sitios; editor = publica y edita; viewer = solo lectura.',
    'mcp.tool.listWorkspaces': 'Lista los workspaces (espacios compartidos) a los que perteneces, con tu rol, número de sitios y URL base. Usa el slug como parámetro workspace de las herramientas de publicación y de sitios para publicar en /s/<workspace>/<slug>/.',
    'mcp.tool.createWorkspace': 'Crea un workspace (espacio compartido cuyos sitios viven en /s/<slug>/<sitio>/). Solo admin. Después agrega miembros con set_workspace_member.',
    'mcp.tool.setWorkspaceMember': 'Agrega a un usuario existente a un workspace o cambia su rol (owner, editor, viewer). Solo admin.',
    'mcp.tool.removeWorkspaceMember': 'Quita a un usuario de un workspace. Solo admin.',
    'mcp.tool.deleteWorkspace': 'Borra un workspace. Solo admin. ATENCIÓN: todos sus sitios dejan de funcionar y van a la papelera (se pueden restaurar como sitios personales durante unos días), y todos los miembros pierden el acceso. Confirma con el usuario antes.',
    'mcp.res.inWorkspace': '\n  Workspace: {name}',
    'mcp.res.wsLine': '- {name} ({slug}) · rol: {role} · sitios: {sites} · miembros: {members}\n  URL: {url}<slug>/',
    'mcp.res.redirects': '\n\nLa URL anterior {old} redirige a la nueva.',
  },
};

function detectLang(env = process.env) {
  const v = env.MIRAGE_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || '';
  return /^es/i.test(v.trim()) ? 'es' : 'en';
}
export const LANG = detectLang();

/** Traduce `key` con interpolación {param}; si falta en el idioma, usa inglés. */
export function tr(key, params) {
  const s = MESSAGES[LANG][key] ?? MESSAGES.en[key] ?? key;
  if (!params || typeof s !== 'string') return s;
  return s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
}

/** Respuesta afirmativa a una confirmación (s/sí/y/yes en cualquier idioma). */
const isYes = (a) => ['s', 'si', 'sí', 'y', 'yes'].includes(a);

// ───────────────────────── utilidades ─────────────────────────

const log = (...a) => process.stderr.write(a.join(' ') + '\n');

function humanSize(n) {
  if (!Number.isFinite(n)) return '-';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return (i === 0 ? String(n) : n.toFixed(n < 10 ? 1 : 0)) + ' ' + u[i];
}

export function slugify(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const EXPIRY_OPTIONS = ['never', '1h', '1d', '7d', '30d'];
const MD_EXT = new Set(['.md', '.markdown']);

// Fecha ISO 8601 (el servidor valida que sea futura y ≤ 1 año): YYYY-MM-DD[THH:MM[:SS[.sss]][Z|±HH:MM]]
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/i;

function checkExpires(v) {
  if (v === undefined || v === null || v === '') return undefined;
  if (!EXPIRY_OPTIONS.includes(v) && !ISO_DATE_RE.test(String(v).trim()))
    throw new CliError(tr('err.expires', { v, list: EXPIRY_OPTIONS.join(', ') }));
  return String(v).trim();
}

/** "en 3d" / "in 3d", "en 5h", "en 12m", "expirado" o "—" (nunca). */
function relExpiry(iso, now = Date.now()) {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const s = Math.floor((t - now) / 1000);
  if (s <= 0) return tr('rel.expired');
  if (s < 3600) return tr('rel.m', { n: Math.max(1, Math.floor(s / 60)) });
  if (s < 86400) return tr('rel.h', { n: Math.floor(s / 3600) });
  return tr('rel.d', { n: Math.floor(s / 86400) });
}

function fmtDate(iso) {
  return String(iso || '').replace('T', ' ').replace(/Z$/, '').slice(0, 16);
}

// Referencia de un sitio: "nombre" (personal) o "workspace/nombre" (se sirve en /s/<workspace>/<nombre>/)
const REF_RE = /^(?:[a-z0-9][a-z0-9-]{0,62}\/)?[a-z0-9][a-z0-9-]{0,62}$/;
const ROLES = ['owner', 'editor', 'viewer'];

function checkSlug(slug) {
  if (!REF_RE.test(slug || '')) throw new CliError(tr('err.slug', { slug }));
  return slug;
}

// Workspace por defecto de los comandos de sitios: -w/--workspace o MIRAGE_WORKSPACE ("~" = personal)
let DEFAULT_WS = process.env.MIRAGE_WORKSPACE || undefined;

/** Une un slug y un workspace en la referencia "ws/nombre". Un slug que ya trae "ws/" se respeta. */
function toRef(slug, ws = DEFAULT_WS) {
  slug = String(slug ?? '').trim();
  if (!slug || !ws || ws === '~' || slug.includes('/')) return slug;
  return `${ws}/${slug}`;
}

function randomDocSlug() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const rnd = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `doc-${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${rnd}`;
}

function markdownTitle(md) {
  const m = /^\s{0,3}#\s+(.+?)\s*#*\s*$/m.exec(md || '');
  return m ? m[1].trim() : '';
}

function htmlTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html || '');
  if (!m) return '';
  return m[1]
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// ───────────────────────── CRC32 ─────────────────────────

let CRC_TABLE = null;
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ───────────────────────── ZIP ─────────────────────────

const STORE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'zip', 'gz', 'mp4', 'webm', 'mp3', 'woff', 'woff2', 'pdf']);
const EXCLUDE = new Set(['.git', 'node_modules', '.DS_Store', '__MACOSX', 'Thumbs.db']);
const MAX32 = 0xffffffff;

function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** Recorre una carpeta y devuelve [{name (posix, relativo), abs}] sin seguir symlinks. */
export function walkDir(root) {
  const out = [];
  const rec = (dir, rel) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (EXCLUDE.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) rec(abs, r);
      else if (e.isFile()) out.push({ name: r, abs });
    }
  };
  rec(root, '');
  return out;
}

/** Crea un ZIP en memoria. entries: [{name, data: Buffer}] */
export function buildZip(entries) {
  if (entries.length > 0xffff) throw new CliError(tr('err.zipTooManyFiles', { n: entries.length }));
  const { time, date } = dosDateTime();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    if (data.length > MAX32) throw new CliError(tr('err.zipFileTooBig', { name }));
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const ext = path.extname(name).slice(1).toLowerCase();
    let method = 0;
    let payload = data;
    if (!STORE_EXT.has(ext) && data.length > 0) {
      const def = zlib.deflateRawSync(data, { level: 6 });
      if (def.length < data.length) {
        method = 8;
        payload = def;
      }
    }
    const flags = 0x0800; // UTF-8
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x0314, 4); // versión creadora: Unix, 2.0
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30); // extra
    ch.writeUInt16LE(0, 32); // comentario
    ch.writeUInt16LE(0, 34); // disco
    ch.writeUInt16LE(0, 36); // attrs internos
    ch.writeUInt32LE(((0o100644 << 16) >>> 0), 38); // attrs externos (rw-r--r--)
    if (offset > MAX32) throw new CliError(tr('err.zipOver4gb'));
    ch.writeUInt32LE(offset, 42);

    locals.push(lh, nameBuf, payload);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + payload.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  if (offset > MAX32 || offset + cdSize > MAX32) throw new CliError(tr('err.zipOver4gb'));
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function zipFolder(dir) {
  const files = walkDir(dir);
  if (!files.length) throw new CliError(tr('err.folderEmpty', { dir }));
  let total = 0;
  const entries = files.map((f) => {
    const data = fs.readFileSync(f.abs);
    total += data.length;
    if (total > MAX32) throw new CliError(tr('err.contentOver4gb'));
    return { name: f.name, data };
  });
  return { zip: buildZip(entries), count: entries.length };
}

// ───────────────────────── config ─────────────────────────

function readConfigFile() {
  try {
    const file = fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : LEGACY_CONFIG_FILE;
    return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeConfigFile(cfg) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_FILE, 0o600);
  } catch {}
}

function getConfig() {
  const f = readConfigFile();
  const url = ((process.env.MIRAGE_URL || process.env.DOCS_URL) || f.url || DEFAULT_URL).replace(/\/+$/, '');
  const token = process.env.MIRAGE_TOKEN || process.env.DOCS_TOKEN || f.token || '';
  return { url, token };
}

// ───────────────────────── API ─────────────────────────

async function api(method, p, { body, contentType, cfg, token } = {}) {
  cfg = cfg || getConfig();
  const tok = token ?? cfg.token;
  if (!tok) throw new CliError(tr('err.noSession'));
  const headers = { Authorization: `Bearer ${tok}`, Accept: 'application/json', 'Accept-Language': LANG };
  let payload = body;
  if (body !== undefined && contentType === undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  } else if (contentType) headers['Content-Type'] = contentType;
  let res;
  try {
    res = await fetch(cfg.url + p, { method, headers, body: payload });
  } catch (e) {
    throw new CliError(tr('err.connect', { url: cfg.url, msg: e.cause?.message || e.message }));
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data && data.error) || text.slice(0, 200) || res.statusText;
    if (res.status === 401) throw new CliError(tr('err.unauthorized', { msg }));
    throw new CliError(tr('err.http', { status: res.status, msg }));
  }
  if (data === null) throw new CliError(tr('err.unexpected', { status: res.status }));
  return data;
}

const enc = encodeURIComponent;

// Funciones compartidas (devuelven datos, no imprimen)

export async function getMe(cfg) {
  return (await api('GET', '/api/me', { cfg })).user;
}

/** Sitios visibles; `ws` filtra por workspace ("~" = solo personales). */
export async function listSites(ws = DEFAULT_WS) {
  return (await api('GET', `/api/sites${ws ? `?workspace=${enc(ws)}` : ''}`)).sites || [];
}

export async function listWorkspaces() {
  return (await api('GET', '/api/workspaces')).workspaces || [];
}

const wsPath = (ws) => {
  if (!SLUG_RE.test(ws || '')) throw new CliError(tr('err.wsSlug', { ws }));
  return `/api/workspaces/${enc(ws)}`;
};

export async function createWorkspace(slug, name, icon) {
  return (await api('POST', '/api/workspaces', { body: { slug, ...(name ? { name } : {}), ...(icon ? { icon } : {}) } })).workspace;
}

export async function workspaceMembers(ws) {
  return (await api('GET', `${wsPath(ws)}/members`)).members || [];
}

export async function setWorkspaceMember(ws, email, role = 'editor') {
  if (!ROLES.includes(role)) throw new CliError(tr('err.role', { role, list: ROLES.join(', ') }));
  return (await api('PUT', `${wsPath(ws)}/members`, { body: { email, role } })).members || [];
}

/** Quita a un miembro por email (la API pide su user_id: se busca en la lista de miembros). */
export async function removeWorkspaceMember(ws, email) {
  const m = (await workspaceMembers(ws)).find((x) => x.email.toLowerCase() === String(email).trim().toLowerCase());
  if (!m) throw new CliError(tr('err.notMember', { email, ws }));
  return (await api('DELETE', `${wsPath(ws)}/members/${m.user_id}`)).members || [];
}

export async function deleteWorkspace(ws) {
  return api('DELETE', wsPath(ws));
}

/** Invita a `email`; workspaces: [{ workspace, role }] ("*" = todos los actuales). send: undefined = si hay correo. */
export async function createInvite(email, workspaces = [], send) {
  return api('POST', '/api/invites', { body: { email, workspaces, ...(send === undefined ? {} : { send }) } });
}

export async function listInvites() {
  return (await api('GET', '/api/invites')).invites || [];
}

export async function renewInvite(id, send) {
  return api('POST', `/api/invites/${enc(id)}/renew`, { body: send === undefined ? {} : { send } });
}

export async function getStats({ workspace, site, days } = {}) {
  const p = new URLSearchParams();
  if (site) p.set('site', toRef(site));
  else if (workspace && workspace !== 'all') p.set('workspace', workspace === '~' ? 'personal' : workspace);
  if (days) p.set('days', String(days));
  p.set('tz', String(-new Date().getTimezoneOffset()));
  return api('GET', `/api/stats?${p}`);
}

export async function revokeInvite(id) {
  return api('DELETE', `/api/invites/${enc(id)}`);
}

export async function deleteSite(slug) {
  checkSlug(slug);
  return api('DELETE', `/api/sites/${enc(slug)}`);
}

/** Lista de etiquetas: array o "a,b". */
const tagList = (v) => (v === undefined || v === null ? undefined : (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean));

export async function updateSite(slug, { title, visibility, password, newSlug, moveTo, note, tags, addTags, removeTags } = {}) {
  checkSlug(slug);
  const b = {};
  if (title !== undefined) b.title = title;
  if (note !== undefined) b.note = note;
  if (tags !== undefined) b.tags = tagList(tags);
  if (addTags !== undefined && tagList(addTags).length) b.add_tags = tagList(addTags);
  if (removeTags !== undefined && tagList(removeTags).length) b.remove_tags = tagList(removeTags);
  if (newSlug !== undefined) b.slug = newSlug;
  // moveTo: slug del workspace destino, o "~" / null = a lo personal
  if (moveTo !== undefined) b.workspace = moveTo === '~' || moveTo === '' ? null : moveTo;
  if (visibility !== undefined) {
    if (visibility !== 'public' && visibility !== 'password') throw new CliError(tr('err.visibility'));
    b.visibility = visibility;
  }
  if (password !== undefined && password !== '') b.password = password;
  if (password && visibility === undefined) b.visibility = 'password';
  if (!Object.keys(b).length) throw new CliError(tr('err.nothingToUpdate'));
  return (await api('PATCH', `/api/sites/${enc(slug)}`, { body: b })).site;
}

/** Espacio de etiquetas: un workspace, o el personal (sin workspace o "~"). */
const tagSpace = (ws) => (!ws || ws === '~' || ws === '*' ? 'personal' : ws);

export async function listTags(ws = DEFAULT_WS) {
  return (await api('GET', `/api/tags?workspace=${enc(tagSpace(ws))}`)).tags || [];
}

export async function updateTag(ws, name, { color, newName } = {}) {
  const b = { workspace: tagSpace(ws), name };
  if (color !== undefined) b.color = color;
  if (newName !== undefined) b.new_name = newName;
  return (await api('PATCH', '/api/tags', { body: b })).tag;
}

export async function siteFiles(slug) {
  checkSlug(slug);
  return (await api('GET', `/api/sites/${enc(slug)}/files`)).files || [];
}

async function deployBody(slug, body, contentType, { title, password, expires, filename, tags, note } = {}) {
  checkSlug(slug);
  const params = new URLSearchParams();
  if (title) params.set('title', title);
  const tl = tagList(tags);
  if (tl && tl.length) params.set('tags', tl.join(','));
  if (note) params.set('note', note);
  if (checkExpires(expires)) params.set('expires', expires);
  if (filename) params.set('filename', filename);
  const q = params.size ? `?${params}` : '';
  const r = await api('POST', `/api/sites/${enc(slug)}/deploy${q}`, { body, contentType });
  let site = r.site;
  if (password) site = await updateSite(slug, { visibility: 'password', password });
  return { site, url: r.url, bytes: body.length };
}

/** Prepara el cuerpo a subir a partir de una ruta. */
export function preparePath(p) {
  const abs = path.resolve(p);
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new CliError(tr('err.pathMissing', { p }));
  }
  const base = path.basename(abs);
  const ext = path.extname(base).toLowerCase();
  const stem = st.isDirectory() ? base : base.slice(0, base.length - ext.length) || base;
  let body, contentType, kind, count, filename;
  if (st.isDirectory()) {
    const z = zipFolder(abs);
    body = z.zip;
    count = z.count;
    contentType = 'application/zip';
    kind = 'folder';
  } else if (st.isFile()) {
    if (st.size > MAX32) throw new CliError(tr('err.fileTooBig'));
    const data = fs.readFileSync(abs);
    if (ext === '.zip') {
      body = data;
      contentType = 'application/zip';
      kind = 'zip';
    } else if (ext === '.html' || ext === '.htm') {
      body = data;
      contentType = 'text/html; charset=utf-8';
      kind = 'html';
    } else if (MD_EXT.has(ext)) {
      body = data;
      contentType = 'text/markdown; charset=utf-8';
      filename = base;
      kind = 'markdown';
    } else {
      body = buildZip([{ name: base, data }]);
      contentType = 'application/zip';
      kind = 'file';
    }
    count = 1;
  } else {
    throw new CliError(tr('err.pathUnsupported', { p }));
  }
  if (process.env.MIRAGE_ZIP_OUT && contentType === 'application/zip') {
    fs.writeFileSync(process.env.MIRAGE_ZIP_OUT, body);
    log(tr('zipDumped', { file: process.env.MIRAGE_ZIP_OUT }));
  }
  return { abs, body, contentType, kind, count, filename, defaultSlug: slugify(stem) };
}

export async function publishPath(p, { slug, title, password, expires, workspace, tags, note } = {}) {
  checkExpires(expires);
  const prep = preparePath(p);
  const s = toRef(slug || prep.defaultSlug, workspace);
  if (!s) throw new CliError(tr('err.noSlug'));
  const r = await deployBody(s, prep.body, prep.contentType, { title, password, expires, filename: prep.filename, tags, note });
  return { ...r, kind: prep.kind, count: prep.count };
}

export async function publishHtml(html, { slug, title, password, expires, workspace, tags, note } = {}) {
  if (typeof html !== 'string' || !html.trim()) throw new CliError(tr('err.htmlEmpty'));
  checkExpires(expires);
  const s = toRef(slug || slugify(title || htmlTitle(html)) || randomDocSlug(), workspace);
  return deployBody(s, Buffer.from(html, 'utf8'), 'text/html; charset=utf-8', { title, password, expires, tags, note });
}

export async function publishMarkdown(md, { slug, title, password, expires, workspace, tags, note } = {}) {
  if (typeof md !== 'string' || !md.trim()) throw new CliError(tr('err.mdEmpty'));
  checkExpires(expires);
  const s = toRef(slug || slugify(title || markdownTitle(md)) || randomDocSlug(), workspace);
  return deployBody(s, Buffer.from(md, 'utf8'), 'text/markdown; charset=utf-8', { title, password, expires, filename: 'index.md', tags, note });
}

export async function listVersions(slug) {
  checkSlug(slug);
  return (await api('GET', `/api/sites/${enc(slug)}/versions`)).versions || [];
}

function checkVersionN(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1) throw new CliError(tr('err.version', { n }));
  return v;
}

export async function rollbackSite(slug, n) {
  checkSlug(slug);
  const v = checkVersionN(n);
  return (await api('POST', `/api/sites/${enc(slug)}/rollback/${v}`)).site;
}

function siteUrl(slug, cfg = getConfig()) {
  return `${cfg.url}/s/${slug}/`;
}

function openBrowser(url) {
  const plat = process.platform;
  const [cmd, args] =
    plat === 'darwin' ? ['open', [url]] : plat === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]];
  try {
    const ch = spawn(cmd, args, { stdio: 'ignore', detached: true });
    ch.on('error', () => log(tr('browserFail', { url })));
    ch.unref();
  } catch {
    log(tr('browserFail', { url }));
  }
}

// ───────────────────────── entrada interactiva ─────────────────────────

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(question, (a) => {
      rl.close();
      resolve(a);
    });
  });
}

function askHidden(question) {
  if (!process.stdin.isTTY) {
    // Entrada por pipe: leer una línea
    return new Promise((resolve) => {
      const rl = readline.createInterface({ input: process.stdin });
      let done = false;
      rl.once('line', (l) => {
        done = true;
        rl.close();
        resolve(l.trim());
      });
      rl.once('close', () => !done && resolve(''));
    });
  }
  return new Promise((resolve) => {
    process.stderr.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let buf = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stderr.write('\n');
          return resolve(buf.trim());
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          process.stderr.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

// ───────────────────────── args ─────────────────────────

const BOOL_FLAGS = new Set(['open', 'json', 'y', 'yes', 'help', 'h', 'version', 'v', 'force', 'no-email', 'clear']);
/** Opciones que se pueden repetir (--ws a:editor --ws b:viewer): se juntan en una lista. */
const MULTI_FLAGS = new Set(['ws', 'tag', 'rm']);

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--') || (a.startsWith('-') && a.length > 1 && !/^-\d/.test(a))) {
      const raw = a.replace(/^--?/, '');
      const eq = raw.indexOf('=');
      const k = eq >= 0 ? raw.slice(0, eq) : raw;
      let v;
      if (eq >= 0) v = raw.slice(eq + 1);
      else if (BOOL_FLAGS.has(raw)) v = true;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) v = argv[++i];
      else v = true;
      if (MULTI_FLAGS.has(k)) (opts[k] = Array.isArray(opts[k]) ? opts[k] : []).push(v);
      else opts[k] = v;
    } else pos.push(a);
  }
  return { pos, opts };
}

/** Opción repetible (--tag a --tag b,c) → lista. */
function multiOpt(opts, k) {
  const v = opts[k];
  if (v === undefined) return undefined;
  const list = (Array.isArray(v) ? v : [v]).flatMap((x) => {
    if (x === true) throw new CliError(tr('err.missingValue', { k }));
    return String(x).split(',');
  });
  return list.map((x) => x.trim()).filter(Boolean);
}

function strOpt(opts, k) {
  const v = opts[k];
  if (v === undefined) return undefined;
  if (v === true) throw new CliError(tr('err.missingValue', { k }));
  return String(v);
}

// ───────────────────────── comandos CLI ─────────────────────────

const help = () => tr('help', { version: VERSION, expiry: EXPIRY_OPTIONS.join(' | '), config: CONFIG_FILE });

async function cmdLogin(opts) {
  const file = readConfigFile();
  const url = (strOpt(opts, 'url') || (process.env.MIRAGE_URL || process.env.DOCS_URL) || file.url || DEFAULT_URL).replace(/\/+$/, '');
  let token = strOpt(opts, 'token');
  if (!token) {
    log(tr('login.prompt', { url }));
    token = await askHidden('Token: ');
  }
  if (!token) throw new CliError(tr('err.noToken'));
  const user = await getMe({ url, token });
  writeConfigFile({ ...file, url, token });
  log(tr('login.ok', { email: user.email, admin: user.role === 'admin' ? ' (admin)' : '', url }));
  log(tr('login.saved', { file: CONFIG_FILE }));
}

function cmdLogout() {
  const file = readConfigFile();
  if (!file.token) {
    log(tr('logout.none'));
    return;
  }
  delete file.token;
  writeConfigFile(file);
  log(tr('logout.ok', { file: CONFIG_FILE }));
  if (process.env.MIRAGE_TOKEN || process.env.DOCS_TOKEN) log(tr('logout.envWarn'));
}

async function cmdWhoami() {
  const cfg = getConfig();
  const u = await getMe(cfg);
  console.log(tr('whoami', { who: u.name ? u.name + ' <' + u.email + '>' : u.email, role: u.role, url: cfg.url }));
}

async function cmdPublish(pos, opts) {
  const p = pos[0];
  if (!p) throw new CliError(tr('usage.publish'));
  const password = strOpt(opts, 'password');
  const expires = checkExpires(strOpt(opts, 'expires'));
  const tags = multiOpt(opts, 'tag');
  const r = await publishPath(p, { slug: strOpt(opts, 'slug'), title: strOpt(opts, 'title'), password, expires, tags, note: strOpt(opts, 'note') });
  const what = r.kind === 'folder' ? `${tr(r.count === 1 ? 'files.one' : 'files.other', { n: r.count })} (zip)` : tr(`kind.${r.kind}`);
  log(tr('publish.uploaded', { size: humanSize(r.bytes), what }));
  const exp = r.site.expires_at ? tr('publish.expires', { rel: relExpiry(r.site.expires_at), date: fmtDate(r.site.expires_at) }) : '';
  log(tr('publish.site', { title: r.site.title, slug: r.site.slug, prot: password ? tr('publish.protected') : '', exp }));
  console.log(r.url);
  if (opts.open) openBrowser(r.url);
}

function table(rows, headers) {
  const all = [headers, ...rows];
  const w = headers.map((_, i) => Math.max(...all.map((r) => String(r[i]).length)));
  return all.map((r) => r.map((c, i) => String(c).padEnd(w[i])).join('  ').trimEnd()).join('\n');
}

function trunc(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

async function cmdList(opts) {
  let sites = await listSites();
  const want = multiOpt(opts, 'tag');
  if (want && want.length && sites.length) {
    const lc = want.map((x) => x.replace(/^#+/, '').toLowerCase());
    sites = sites.filter((s) => (s.tags || []).some((x) => lc.includes(x.name.toLowerCase())));
    if (!sites.length && !opts.json) {
      log(tr('list.noTagged', { tags: want.join(', ') }));
      return;
    }
  }
  if (opts.json) {
    console.log(JSON.stringify(sites, null, 2));
    return;
  }
  if (!sites.length) {
    log(DEFAULT_WS && DEFAULT_WS !== '~' ? tr('list.emptyWs', { ws: DEFAULT_WS }) : tr('list.empty'));
    return;
  }
  // El slug de un sitio de workspace es "ws/nombre": ese prefijo es la columna del workspace
  const rows = sites.map((s) => [
    s.slug,
    trunc(s.title, 40),
    tr(s.visibility === 'password' ? 'vis.password' : 'vis.public'),
    tr(s.sandbox ? 'yes' : 'no'),
    humanSize(s.size),
    fmtDate(s.updated_at),
    relExpiry(s.expires_at),
    String(s.views ?? 0),
    String(s.versions ?? 0),
    trunc((s.tags || []).map((x) => x.name).join(', '), 40),
  ]);
  console.log(table(rows, tr('list.headers')));
}

async function cmdTag(pos, opts) {
  const slug = toRef(pos[0]);
  if (!slug) throw new CliError(tr('usage.tag'));
  const add = pos.slice(1).flatMap((x) => x.split(','));
  const rm = multiOpt(opts, 'rm');
  const set = opts.clear ? [] : strOpt(opts, 'set');
  let site;
  if (!add.length && !rm && set === undefined) site = (await listSites(slug.includes('/') ? slug.slice(0, slug.indexOf('/')) : '~')).find((s) => s.slug === slug);
  else site = await updateSite(slug, { tags: set, addTags: add, removeTags: rm });
  if (!site) throw new CliError(tr('err.siteNotFound', { slug }));
  if (opts.json) return console.log(JSON.stringify(site.tags || [], null, 2));
  const names = (site.tags || []).map((x) => x.name);
  log(names.length ? tr('tag.list', { slug: site.slug, tags: names.join(', ') }) : tr('tag.none', { slug: site.slug }));
}

async function cmdTags(pos, opts) {
  const sub = pos[0] || 'ls';
  if (sub === 'color' || sub === 'rename') {
    const [name, value] = [pos[1], pos[2]];
    if (!name || !value) throw new CliError(tr('usage.tags'));
    const r = await updateTag(DEFAULT_WS, name, sub === 'color' ? { color: value } : { newName: value });
    return log(tr('tags.updated', { name: r.name, color: r.color, sites: r.sites }));
  }
  if (sub !== 'ls' && sub !== 'list') throw new CliError(tr('usage.tags'));
  const tags = await listTags();
  if (opts.json) return console.log(JSON.stringify(tags, null, 2));
  if (!tags.length) return log(tr('tags.none'));
  console.log(table(tags.map((x) => [x.name, x.color, String(x.count)]), tr('tags.headers')));
}

async function cmdNote(pos, opts) {
  const slug = toRef(pos[0]);
  if (!slug) throw new CliError(tr('usage.note'));
  const text = pos.slice(1).join(' ');
  if (!text && !opts.clear) {
    const site = (await listSites(slug.includes('/') ? slug.slice(0, slug.indexOf('/')) : '~')).find((s) => s.slug === slug);
    if (!site) throw new CliError(tr('err.siteNotFound', { slug }));
    if (opts.json) return console.log(JSON.stringify({ note: site.note, note_by: site.note_by, note_at: site.note_at }, null, 2));
    if (!site.note) return log(tr('note.none', { slug }));
    console.log(site.note);
    if (site.note_by) log(tr('note.by', { name: site.note_by.name || site.note_by.email, date: fmtDate(site.note_at) }));
    return;
  }
  await updateSite(slug, { note: opts.clear ? '' : text });
  log(tr(opts.clear ? 'note.cleared' : 'note.saved', { slug }));
}

async function cmdVersions(pos, opts) {
  const slug = toRef(pos[0]);
  if (!slug) throw new CliError(tr('usage.versions'));
  const versions = await listVersions(slug);
  if (opts.json) {
    console.log(JSON.stringify(versions, null, 2));
    return;
  }
  if (!versions.length) {
    log(tr('versions.none', { slug }));
    return;
  }
  console.log(table(versions.map((v) => [String(v.n), fmtDate(v.created_at), humanSize(v.size), String(v.files)]), tr('versions.headers')));
}

async function cmdRollback(pos, opts) {
  const slug = toRef(pos[0]);
  const n = pos[1];
  if (!slug || n === undefined) throw new CliError(tr('usage.rollback'));
  checkSlug(slug);
  const v = checkVersionN(n);
  if (!opts.y && !opts.yes && process.stdin.isTTY) {
    const a = (await ask(tr('rollback.confirm', { v, slug }))).trim().toLowerCase();
    if (!isYes(a)) {
      log(tr('cancelled'));
      return;
    }
  }
  const site = await rollbackSite(slug, v);
  log(tr('rollback.ok', { v, slug: site.slug }));
  console.log(siteUrl(site.slug));
}

async function cmdFiles(pos) {
  const slug = toRef(pos[0]);
  if (!slug) throw new CliError(tr('usage.files'));
  const files = await siteFiles(slug);
  if (!files.length) {
    log(tr('files.none'));
    return;
  }
  console.log(table(files.map((f) => [humanSize(f.size), f.path]), tr('files.headers')));
}

async function cmdRm(pos, opts) {
  const slug = toRef(pos[0]);
  if (!slug) throw new CliError(tr('usage.rm'));
  checkSlug(slug);
  if (!opts.y && !opts.yes && process.stdin.isTTY) {
    const a = (await ask(tr('rm.confirm', { slug }))).trim().toLowerCase();
    if (!isYes(a)) {
      log(tr('cancelled'));
      return;
    }
  }
  const r = await deleteSite(slug);
  log(r && r.trash_days > 0 ? tr('rm.trashed', { slug, days: r.trash_days }) : tr('rm.ok', { slug }));
}

// ───────────────────────── pull (descarga y extrae un zip) ─────────────────────────

/** Descarga binaria con el token (el resto de la API devuelve JSON). */
async function apiBinary(p) {
  const cfg = getConfig();
  if (!cfg.token) throw new CliError(tr('err.noSession'));
  let res;
  try {
    res = await fetch(cfg.url + p, { headers: { Authorization: `Bearer ${cfg.token}`, 'Accept-Language': LANG } });
  } catch (e) {
    throw new CliError(tr('err.connect', { url: cfg.url, msg: e.cause?.message || e.message }));
  }
  if (!res.ok) {
    const text = await res.text();
    let msg = text.slice(0, 200) || res.statusText;
    try {
      msg = JSON.parse(text).error || msg;
    } catch {}
    if (res.status === 401) throw new CliError(tr('err.unauthorized', { msg }));
    throw new CliError(tr('err.http', { status: res.status, msg }));
  }
  return Buffer.from(await res.arrayBuffer());
}

/** Lee un zip (sin zip64) desde su directorio central → [{ name, data }]. Métodos: store (0) y deflate (8). */
export function readZip(buf) {
  const fail = (msg) => {
    throw new CliError(tr('err.zipRead', { msg }));
  };
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail('EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) fail('bad central directory');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1');
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/')) continue; // carpeta
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) fail(`bad local header: ${name}`);
    // Tamaños del directorio central: con data descriptor (bit 3) la cabecera local los trae en 0
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else fail(`unsupported method ${method}: ${name}`);
    if (data.length !== usize || crc32(data) !== crc) fail(`CRC mismatch: ${name}`);
    out.push({ name, data });
  }
  return out;
}

/** Ruta segura dentro de `root` para una entrada del zip; null si es absoluta o se sale de root. */
function safeJoin(root, name) {
  const norm = name.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm) || norm.includes('\0') || norm.split('/').includes('..')) return null;
  const base = path.resolve(root);
  const dest = path.resolve(base, norm);
  return dest.startsWith(base + path.sep) ? dest : null;
}

async function cmdPull(pos, opts) {
  const slug = toRef(pos[0]);
  if (!slug) throw new CliError(tr('usage.pull'));
  checkSlug(slug);
  // --version n (o --version=n). parseArgs trata --version como booleano: n llega como segundo posicional
  const vRaw = typeof opts.version === 'string' ? opts.version : opts.version === true ? pos[1] : undefined;
  if (opts.version === true && vRaw === undefined) throw new CliError(tr('usage.pull'));
  const v = vRaw === undefined ? undefined : checkVersionN(vRaw);
  const base = slug.slice(slug.indexOf('/') + 1); // "ws/nombre" → carpeta "nombre"
  const dir = path.resolve(strOpt(opts, 'o') || strOpt(opts, 'out') || (v ? `${base}-v${v}` : base));
  let existing = [];
  try {
    existing = fs.readdirSync(dir);
  } catch {}
  if (existing.length && !opts.force) throw new CliError(tr('err.pullExists', { dir }));
  const buf = await apiBinary(`/api/sites/${enc(slug)}/download${v ? `?v=${v}` : ''}`);
  const entries = readZip(buf);
  let bytes = 0;
  let files = 0;
  fs.mkdirSync(dir, { recursive: true });
  for (const { name, data } of entries) {
    const dest = safeJoin(dir, name);
    if (!dest) {
      log(tr('err.zipUnsafe', { name }));
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    bytes += data.length;
    files++;
  }
  log(tr('pull.ok', { slug, ver: v ? tr('pull.ver', { n: v }) : '', files: tr(files === 1 ? 'files.one' : 'files.other', { n: files }), size: humanSize(bytes), dir }));
  console.log(dir);
}

// ───────────────────────── workspaces ─────────────────────────

const wsUrl = (ws, cfg = getConfig()) => `${cfg.url}/s/${ws}/`;
const roleLabel = (r) => (r ? tr(`role.${r}`) : tr('role.none'));

async function confirm(question, opts) {
  if (opts.y || opts.yes) return true;
  if (!process.stdin.isTTY) throw new CliError(tr('err.needYes'));
  return isYes((await ask(question)).trim().toLowerCase());
}

/** mirage workspaces | ws [ls|create|add|rm|members|delete] */
async function cmdWorkspaces(pos, opts) {
  const sub = pos.shift() || 'ls';
  switch (sub) {
    case 'ls':
    case 'list': {
      const list = await listWorkspaces();
      if (opts.json) return console.log(JSON.stringify(list, null, 2));
      if (!list.length) return log(tr('ws.empty'));
      const cfg = getConfig();
      const rows = list.map((w) => [w.slug, trunc(w.name, 30), roleLabel(w.role), String(w.sites ?? 0), String(w.members ?? 0), wsUrl(w.slug, cfg)]);
      return console.log(table(rows, tr('ws.headers')));
    }
    case 'create': {
      const slug = pos[0];
      if (!slug) throw new CliError(tr('usage.ws'));
      const w = await createWorkspace(slug, strOpt(opts, 'name'), strOpt(opts, 'icon'));
      log(tr('ws.created', { name: w.name, slug: w.slug }));
      return console.log(wsUrl(w.slug));
    }
    case 'add': {
      const [ws, email] = pos;
      if (!ws || !email) throw new CliError(tr('usage.ws'));
      const role = strOpt(opts, 'role') || 'editor';
      await setWorkspaceMember(ws, email, role);
      return log(tr('ws.memberSet', { email, role: roleLabel(role), ws }));
    }
    case 'rm':
    case 'remove': {
      const [ws, email] = pos;
      if (!ws || !email) throw new CliError(tr('usage.ws'));
      await removeWorkspaceMember(ws, email);
      return log(tr('ws.memberRemoved', { email, ws }));
    }
    case 'members': {
      const ws = pos[0];
      if (!ws) throw new CliError(tr('usage.ws'));
      const members = await workspaceMembers(ws);
      if (opts.json) return console.log(JSON.stringify(members, null, 2));
      if (!members.length) return log(tr('ws.noMembers', { ws }));
      return console.log(table(members.map((m) => [m.email, trunc(m.name || '', 30), roleLabel(m.role)]), tr('ws.memberHeaders')));
    }
    case 'delete': {
      const ws = pos[0];
      if (!ws) throw new CliError(tr('usage.ws'));
      wsPath(ws);
      if (!(await confirm(tr('ws.deleteConfirm', { ws }), opts))) return log(tr('cancelled'));
      const r = await deleteWorkspace(ws);
      return log(r.trash_days > 0 ? tr('ws.deleted', { ws, n: r.trashed, days: r.trash_days }) : tr('ws.deletedNow', { ws, n: r.trashed }));
    }
    default:
      throw new CliError(tr('usage.ws'));
  }
}

// ───────────────────────── invitaciones ─────────────────────────

const accessList = (a) => (a && a.length ? a.map((x) => `${x.name} (${roleLabel(x.role)})`).join(', ') : tr('invite.personalOnly'));

/** --ws WS:ROL (repetible) y --all-ws ROL → [{ workspace, role }]. */
function inviteAccess(opts) {
  const out = [];
  const list = opts.ws === undefined ? [] : Array.isArray(opts.ws) ? opts.ws : [opts.ws];
  for (const v of list) {
    const m = typeof v === 'string' ? /^([^:]+):(\w+)$/.exec(v.trim()) : null;
    if (!m || !ROLES.includes(m[2]) || (m[1] !== '*' && !SLUG_RE.test(m[1]))) throw new CliError(tr('err.inviteWs', { v: v === true ? '' : v }));
    out.push({ workspace: m[1], role: m[2] });
  }
  const all = strOpt(opts, 'all-ws');
  if (all !== undefined) {
    if (!ROLES.includes(all)) throw new CliError(tr('err.role', { role: all, list: ROLES.join(', ') }));
    out.push({ workspace: '*', role: all });
  }
  return out;
}

/** Resultado de invitar / enlace nuevo: el correo en stderr y el enlace en stdout (para canalizarlo). */
function printInviteLink(r, email) {
  if (!r.mail) log(tr('invite.notMailed'));
  else if (r.mail.sent) log(tr('invite.mailed', { email }));
  else log(tr('invite.mailFailed', { reason: r.mail.error || '' }));
  log(tr('invite.linkWarn'));
  console.log(r.url);
}

async function cmdInvite(pos, opts) {
  const email = pos[0];
  if (!email) throw new CliError(tr('usage.invite'));
  const r = await createInvite(email, inviteAccess(opts), opts['no-email'] ? false : undefined);
  if (opts.json) return console.log(JSON.stringify(r, null, 2));
  if (r.existing) return log(tr('invite.existing', { email, list: accessList(r.added) }));
  log(tr('invite.created', { email, list: r.invite.role === 'admin' ? roleLabel('none') : accessList(r.invite.access), date: r.invite.expires_at }));
  printInviteLink(r, email);
}

/** Mapa de actividad en la terminal: 7 filas × `weeks` columnas con ·░▒▓█. */
function miniHeatmap(daily, weeks = 26) {
  const map = new Map(daily.map((d) => [d.day, d.create + d.publish + d.config]));
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - (weeks - 1) * 7);
  const max = Math.max(1, ...map.values());
  const rows = Array.from({ length: 7 }, () => '');
  for (let w = 0; w < weeks; w++)
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + w * 7 + i);
      if (d > today) { rows[i] += ' '; continue; }
      const v = map.get(key(d)) || 0;
      rows[i] += v <= 0 ? '·' : '░▒▓█'[Math.min(3, Math.ceil((v / max) * 4) - 1)];
    }
  return rows.map((r) => `  ${r}`).join('\n');
}

/** Resumen de /api/stats en texto (CLI y MCP stdio). */
function statsText(s, { heatmap = false } = {}) {
  const sc = s.scope;
  const scope = sc.kind === 'all' || sc.kind === 'personal' ? tr(`stats.scope.${sc.kind}`) : sc.kind === 'site' ? sc.slug : sc.name;
  const st = s.storage;
  const p = s.totals.period;
  const lines = [
    tr('stats.head', { scope, days: s.days }),
    tr('stats.storage', {
      used: humanSize(st.used),
      quota: st.quota !== null ? tr('stats.quota', { quota: humanSize(st.quota), free: humanSize(st.available ?? 0) }) : '',
      live: humanSize(st.live),
      versions: humanSize(st.versions),
      trash: humanSize(st.trash),
    }),
  ];
  if (st.server && st.server.limit) lines.push(tr('stats.server', { used: humanSize(st.server.used), limit: humanSize(st.server.limit) }));
  if (st.disk) lines.push(tr('stats.disk', { free: humanSize(st.disk.free), total: humanSize(st.disk.total) }));
  lines.push(tr('stats.totals', { sites: s.totals.sites, create: p.create, publish: p.publish, config: p.config, views: p.views, total: s.totals.views_total }));
  if (heatmap) lines.push('', tr('stats.activity'), miniHeatmap(s.daily));
  if (s.top.length) {
    lines.push('', tr('stats.top'));
    for (const r of s.top) lines.push(tr('stats.topLine', { site: r.slug, views: r.views, publishes: r.publishes, size: humanSize(r.size) }));
  }
  if (s.recent.length) {
    lines.push('', tr('stats.recent'));
    for (const e of s.recent.slice(0, 10)) lines.push(`- ${e.at} ${e.type} ${e.site}${e.actor ? ` (${e.actor.email})` : ''}`);
  }
  return lines.join('\n');
}

/** mirage stats [--ws WS|personal] [--site SLUG] [--days N] [--json] */
async function cmdStats(pos, opts) {
  const ws = Array.isArray(opts.ws) ? opts.ws[0] : opts.ws;
  const days = opts.days === undefined ? undefined : Number(opts.days);
  if (days !== undefined && ![30, 90, 365].includes(days)) throw new CliError(tr('usage.stats'));
  const s = await getStats({ workspace: ws, site: opts.site || pos[0], days });
  if (opts.json) return console.log(JSON.stringify(s, null, 2));
  console.log(statsText(s, { heatmap: true }));
}

/** mirage invites [ls] | renew <id> | revoke <id> */
async function cmdInvites(pos, opts) {
  const sub = pos.shift() || 'ls';
  const id = () => {
    const n = Number(pos[0]);
    if (!Number.isInteger(n) || n <= 0) throw new CliError(tr('usage.invites'));
    return n;
  };
  switch (sub) {
    case 'ls':
    case 'list': {
      const list = await listInvites();
      if (opts.json) return console.log(JSON.stringify(list, null, 2));
      if (!list.length) return log(tr('invite.empty'));
      const rows = list.map((i) => [String(i.id), i.email, tr(`invite.st.${i.status}`), trunc(i.role === 'admin' ? roleLabel('none') : accessList(i.access), 40), i.status === 'accepted' ? '—' : i.expires_at]);
      return console.log(table(rows, tr('invite.headers')));
    }
    case 'renew': {
      const r = await renewInvite(id(), opts['no-email'] ? false : undefined);
      if (opts.json) return console.log(JSON.stringify(r, null, 2));
      log(tr('invite.renewed', { email: r.invite.email, date: r.invite.expires_at }));
      return printInviteLink(r, r.invite.email);
    }
    case 'revoke':
    case 'rm': {
      const n = id();
      await revokeInvite(n);
      return log(tr('invite.revoked', { id: n }));
    }
    default:
      throw new CliError(tr('usage.invites'));
  }
}

function cmdOpen(pos) {
  const slug = toRef(pos[0]);
  if (!slug) throw new CliError(tr('usage.open'));
  checkSlug(slug);
  const url = siteUrl(slug);
  console.log(url);
  openBrowser(url);
}

// ───────────────────────── MCP (stdio, JSON-RPC 2.0) ─────────────────────────

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/** Herramientas en el idioma de la CLI (nombres y esquemas idénticos en todos los idiomas). */
function buildTools() {
  // Sin enum: también admite una fecha ISO 8601
  const EXPIRES_SCHEMA = { type: 'string', description: tr('mcp.prop.expires') };
  // Workspace opcional: /s/<workspace>/<slug>/ (también vale slug "ws/nombre")
  const WS_SCHEMA = { type: 'string', description: tr('mcp.prop.workspace') };
  const WS_REF = { type: 'string', description: tr('mcp.prop.wsRef') };
  const EMAIL = { type: 'string', description: tr('mcp.prop.memberEmail') };
  const TAGS = (key) => ({ type: 'array', items: { type: 'string' }, description: tr(key) });
  const NOTE = { type: 'string', description: tr('mcp.prop.note') };
  return [
    {
      name: 'publish_path',
      description: tr('mcp.tool.publishPath'),
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: tr('mcp.prop.path') },
          slug: { type: 'string', description: tr('mcp.prop.slugDerived') },
          workspace: WS_SCHEMA,
          title: { type: 'string', description: tr('mcp.prop.title') },
          password: { type: 'string', description: tr('mcp.prop.password') },
          expires: EXPIRES_SCHEMA,
          tags: TAGS('mcp.prop.publishTags'),
          note: NOTE,
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
    {
      name: 'publish_html',
      description: tr('mcp.tool.publishHtml'),
      inputSchema: {
        type: 'object',
        properties: {
          html: { type: 'string', description: tr('mcp.prop.html') },
          slug: { type: 'string', description: tr('mcp.prop.slug') },
          workspace: WS_SCHEMA,
          title: { type: 'string', description: tr('mcp.prop.title') },
          expires: EXPIRES_SCHEMA,
          tags: TAGS('mcp.prop.publishTags'),
          note: NOTE,
        },
        required: ['html'],
        additionalProperties: false,
      },
    },
    {
      name: 'publish_markdown',
      description: tr('mcp.tool.publishMarkdown'),
      inputSchema: {
        type: 'object',
        properties: {
          markdown: { type: 'string', description: tr('mcp.prop.markdown') },
          slug: { type: 'string', description: tr('mcp.prop.slug') },
          workspace: WS_SCHEMA,
          title: { type: 'string', description: tr('mcp.prop.title') },
          expires: EXPIRES_SCHEMA,
          tags: TAGS('mcp.prop.publishTags'),
          note: NOTE,
        },
        required: ['markdown'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_versions',
      description: tr('mcp.tool.listVersions'),
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', description: tr('mcp.prop.siteSlug') }, workspace: WS_SCHEMA },
        required: ['slug'],
        additionalProperties: false,
      },
    },
    {
      name: 'rollback_site',
      description: tr('mcp.tool.rollbackSite'),
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: tr('mcp.prop.siteSlug') },
          workspace: WS_SCHEMA,
          n: { type: 'integer', minimum: 1, description: tr('mcp.prop.n') },
        },
        required: ['slug', 'n'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_sites',
      description: tr('mcp.tool.listSites'),
      inputSchema: {
        type: 'object',
        properties: { workspace: { type: 'string', description: tr('mcp.prop.workspaceFilter') }, tag: { type: 'string', description: tr('mcp.prop.tagFilter') } },
        additionalProperties: false,
      },
    },
    {
      name: 'delete_site',
      description: tr('mcp.tool.deleteSite'),
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', description: tr('mcp.prop.deleteSlug') }, workspace: WS_SCHEMA },
        required: ['slug'],
        additionalProperties: false,
      },
    },
    {
      name: 'update_site',
      description: tr('mcp.tool.updateSite'),
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: tr('mcp.prop.siteSlug') },
          workspace: WS_SCHEMA,
          title: { type: 'string', description: tr('mcp.prop.newTitle') },
          visibility: { type: 'string', enum: ['public', 'password'], description: tr('mcp.prop.visibility') },
          password: { type: 'string', description: tr('mcp.prop.newPassword') },
          new_slug: { type: 'string', description: tr('mcp.prop.newSlug') },
          move_to_workspace: { type: 'string', description: tr('mcp.prop.moveToWorkspace') },
          note: { type: 'string', description: tr('mcp.prop.noteUpdate') },
          tags: TAGS('mcp.prop.tagsSet'),
          add_tags: TAGS('mcp.prop.addTags'),
          remove_tags: TAGS('mcp.prop.removeTags'),
        },
        required: ['slug'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_tags',
      description: tr('mcp.tool.listTags'),
      inputSchema: { type: 'object', properties: { workspace: { type: 'string', description: tr('mcp.prop.tagsWorkspace') } }, additionalProperties: false },
    },
    {
      name: 'update_tag',
      description: tr('mcp.tool.updateTag'),
      inputSchema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', description: tr('mcp.prop.tagsWorkspace') },
          name: { type: 'string', description: tr('mcp.prop.tagName') },
          color: { type: 'string', enum: ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'] },
          new_name: { type: 'string', description: tr('mcp.prop.tagNewName') },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_workspaces',
      description: tr('mcp.tool.listWorkspaces'),
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'create_workspace',
      description: tr('mcp.tool.createWorkspace'),
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', description: tr('mcp.prop.wsSlug') }, name: { type: 'string', description: tr('mcp.prop.wsName') }, icon: { type: 'string', description: tr('mcp.prop.wsIcon') } },
        required: ['slug'],
        additionalProperties: false,
      },
    },
    {
      name: 'set_workspace_member',
      description: tr('mcp.tool.setWorkspaceMember'),
      inputSchema: {
        type: 'object',
        properties: { workspace: WS_REF, email: EMAIL, role: { type: 'string', enum: ROLES, description: tr('mcp.prop.memberRole') } },
        required: ['workspace', 'email', 'role'],
        additionalProperties: false,
      },
    },
    {
      name: 'remove_workspace_member',
      description: tr('mcp.tool.removeWorkspaceMember'),
      inputSchema: {
        type: 'object',
        properties: { workspace: WS_REF, email: EMAIL },
        required: ['workspace', 'email'],
        additionalProperties: false,
      },
    },
    {
      name: 'delete_workspace',
      description: tr('mcp.tool.deleteWorkspace'),
      inputSchema: { type: 'object', properties: { workspace: WS_REF }, required: ['workspace'], additionalProperties: false },
    },
    {
      name: 'invite_user',
      description: tr('mcp.tool.inviteUser'),
      inputSchema: {
        type: 'object',
        properties: {
          email: { type: 'string', description: tr('mcp.prop.inviteEmail') },
          workspaces: {
            type: 'array',
            description: tr('mcp.prop.inviteWorkspaces'),
            items: {
              type: 'object',
              properties: { workspace: { type: 'string', description: tr('mcp.prop.inviteWs') }, role: { type: 'string', enum: ROLES, description: tr('mcp.prop.memberRole') } },
              required: ['workspace', 'role'],
              additionalProperties: false,
            },
          },
          send_email: { type: 'boolean', description: tr('mcp.prop.inviteSend') },
        },
        required: ['email'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_invites',
      description: tr('mcp.tool.listInvites'),
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'get_stats',
      description: tr('mcp.tool.getStats'),
      inputSchema: {
        type: 'object',
        properties: {
          workspace: { type: 'string', description: tr('mcp.prop.statsWorkspace') },
          site: { type: 'string', description: tr('mcp.prop.statsSite') },
          days: { type: 'number', enum: [30, 90, 365], description: tr('mcp.prop.statsDays') },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'revoke_invite',
      description: tr('mcp.tool.revokeInvite'),
      inputSchema: { type: 'object', properties: { id: { type: 'number', description: tr('mcp.prop.inviteId') } }, required: ['id'], additionalProperties: false },
    },
  ];
}

const str = (v, name, required = false) => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new CliError(tr('err.missingParam', { name }));
    return undefined;
  }
  if (typeof v !== 'string') throw new CliError(tr('err.paramNotText', { name }));
  return v;
};

/** Lista de etiquetas de una llamada MCP: array de textos o "a,b". */
const strList = (v, name) => {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return tagList(v);
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new CliError(tr('err.paramNotText', { name }));
  return v;
};
const tagsNote = (s) =>
  ((s.tags || []).length ? tr('mcp.res.tagsLabel', { tags: s.tags.map((x) => x.name).join(', ') }) : '') +
  (s.note ? tr('mcp.res.noteLabel', { note: trunc(s.note.replace(/\s+/g, ' '), 160) }) : '');

const expiryNote = (site) => (site && site.expires_at ? tr('mcp.expiryNote', { rel: relExpiry(site.expires_at), date: site.expires_at }) : '');

/** Referencia del sitio de una llamada MCP: slug + workspace (o MIRAGE_WORKSPACE). */
const refArg = (a) => toRef(str(a.slug, 'slug', true), str(a.workspace, 'workspace'));

async function callTool(name, a = {}) {
  switch (name) {
    case 'publish_path': {
      const password = str(a.password, 'password');
      const r = await publishPath(str(a.path, 'path', true), { slug: str(a.slug, 'slug'), workspace: str(a.workspace, 'workspace'), title: str(a.title, 'title'), password, expires: str(a.expires, 'expires'), tags: strList(a.tags, 'tags'), note: str(a.note, 'note') });
      return tr('mcp.res.publishedPath', { url: r.url, slug: r.site.slug, title: r.site.title, count: r.count, size: humanSize(r.bytes), prot: password ? tr('publish.protected') : '', exp: expiryNote(r.site) });
    }
    case 'publish_html': {
      const r = await publishHtml(str(a.html, 'html', true), { slug: str(a.slug, 'slug'), workspace: str(a.workspace, 'workspace'), title: str(a.title, 'title'), expires: str(a.expires, 'expires'), tags: strList(a.tags, 'tags'), note: str(a.note, 'note') });
      return tr('mcp.res.publishedHtml', { url: r.url, slug: r.site.slug, title: r.site.title, size: humanSize(r.bytes), exp: expiryNote(r.site) });
    }
    case 'publish_markdown': {
      const r = await publishMarkdown(str(a.markdown, 'markdown', true), { slug: str(a.slug, 'slug'), workspace: str(a.workspace, 'workspace'), title: str(a.title, 'title'), expires: str(a.expires, 'expires'), tags: strList(a.tags, 'tags'), note: str(a.note, 'note') });
      return tr('mcp.res.publishedMd', { url: r.url, slug: r.site.slug, title: r.site.title, size: humanSize(r.bytes), exp: expiryNote(r.site) });
    }
    case 'list_versions': {
      const slug = refArg(a);
      const versions = await listVersions(slug);
      if (!versions.length) return tr('versions.none', { slug });
      return (
        tr('mcp.res.versionsHeader', { n: versions.length, slug }) +
        versions.map((v) => tr('mcp.res.versionLine', { n: v.n, date: fmtDate(v.created_at), size: humanSize(v.size), files: v.files })).join('\n')
      );
    }
    case 'rollback_site': {
      const slug = refArg(a);
      if (a.n === undefined || a.n === null) throw new CliError(tr('err.missingParam', { name: 'n' }));
      const s = await rollbackSite(slug, a.n);
      return tr('mcp.res.rolledBack', { n: a.n, url: siteUrl(s.slug) });
    }
    case 'list_sites': {
      const ws = str(a.workspace, 'workspace');
      let sites = await listSites(ws);
      const want = strList(a.tag, 'tag');
      if (want && want.length && sites.length) {
        const lc = want.map((x) => x.replace(/^#+/, '').toLowerCase());
        sites = sites.filter((s) => (s.tags || []).some((x) => lc.includes(x.name.toLowerCase())));
        if (!sites.length) return tr('list.noTagged', { tags: want.join(', ') });
      }
      if (!sites.length) return ws && ws !== '~' ? tr('list.emptyWs', { ws }) : tr('mcp.res.noSites');
      const cfg = getConfig();
      return (
        tr('mcp.res.sitesHeader', { n: sites.length }) +
        sites
          .map(
            (s) =>
              tr('mcp.res.siteLine', {
                slug: s.slug,
                title: s.title,
                vis: tr(s.visibility === 'password' ? 'mcp.res.visPassword' : 'mcp.res.visPublic'),
                size: humanSize(s.size),
                updated: s.updated_at,
                exp: relExpiry(s.expires_at),
                views: s.views ?? 0,
                versions: s.versions ?? 0,
                url: siteUrl(s.slug, cfg),
              }) + (s.workspace ? tr('mcp.res.inWorkspace', { name: s.workspace.name }) : '') + tagsNote(s),
          )
          .join('\n')
      );
    }
    case 'delete_site': {
      const slug = refArg(a);
      const r = await deleteSite(slug);
      return r && r.trash_days > 0 ? tr('rm.trashed', { slug, days: r.trash_days }) : tr('rm.ok', { slug });
    }
    case 'update_site': {
      const slug = refArg(a);
      const moveTo = a.move_to_workspace === null ? '~' : str(a.move_to_workspace, 'move_to_workspace');
      const s = await updateSite(slug, {
        title: str(a.title, 'title'),
        visibility: str(a.visibility, 'visibility'),
        password: str(a.password, 'password'),
        newSlug: str(a.new_slug, 'new_slug'),
        moveTo,
        note: a.note === null || a.note === '' ? '' : str(a.note, 'note'),
        tags: strList(a.tags, 'tags'),
        addTags: strList(a.add_tags, 'add_tags'),
        removeTags: strList(a.remove_tags, 'remove_tags'),
      });
      const moved = s.slug !== slug ? tr('mcp.res.redirects', { old: siteUrl(slug) }) : '';
      return tr('mcp.res.updated', { url: siteUrl(s.slug), title: s.title, vis: s.visibility }) + tagsNote(s) + moved;
    }
    case 'list_tags': {
      const ws = str(a.workspace, 'workspace');
      const tags = await listTags(ws === 'personal' ? '~' : ws);
      if (!tags.length) return tr('tags.none');
      return tags.map((x) => tr('mcp.res.tagsLine', { name: x.name, color: x.color, count: x.count })).join('\n');
    }
    case 'update_tag': {
      const ws = str(a.workspace, 'workspace');
      const r = await updateTag(ws === 'personal' ? '~' : ws, str(a.name, 'name', true), { color: str(a.color, 'color'), newName: str(a.new_name, 'new_name') });
      return tr('tags.updated', { name: r.name, color: r.color, sites: r.sites });
    }
    case 'list_workspaces': {
      const list = await listWorkspaces();
      if (!list.length) return tr('ws.empty');
      const cfg = getConfig();
      return list
        .map((w) => tr('mcp.res.wsLine', { name: w.name, slug: w.slug, role: roleLabel(w.role), sites: w.sites ?? 0, members: w.members ?? 0, url: wsUrl(w.slug, cfg) }))
        .join('\n');
    }
    case 'create_workspace': {
      const w = await createWorkspace(str(a.slug, 'slug', true), str(a.name, 'name'), str(a.icon, 'icon'));
      return tr('ws.created', { name: w.name, slug: w.slug }) + `\n\nURL: ${wsUrl(w.slug)}<slug>/`;
    }
    case 'set_workspace_member': {
      const ws = str(a.workspace, 'workspace', true);
      const email = str(a.email, 'email', true);
      const role = str(a.role, 'role', true);
      const members = await setWorkspaceMember(ws, email, role);
      return tr('ws.memberSet', { email, role: roleLabel(role), ws }) + '\n\n' + members.map((m) => `- ${m.email} (${roleLabel(m.role)})`).join('\n');
    }
    case 'remove_workspace_member': {
      const ws = str(a.workspace, 'workspace', true);
      const email = str(a.email, 'email', true);
      await removeWorkspaceMember(ws, email);
      return tr('ws.memberRemoved', { email, ws });
    }
    case 'delete_workspace': {
      const ws = str(a.workspace, 'workspace', true);
      const r = await deleteWorkspace(ws);
      return r.trash_days > 0 ? tr('ws.deleted', { ws, n: r.trashed, days: r.trash_days }) : tr('ws.deletedNow', { ws, n: r.trashed });
    }
    case 'invite_user': {
      const email = str(a.email, 'email', true);
      const workspaces = Array.isArray(a.workspaces) ? a.workspaces : [];
      const r = await createInvite(email, workspaces, typeof a.send_email === 'boolean' ? a.send_email : undefined);
      if (r.existing) return tr('invite.existing', { email, list: accessList(r.added) });
      const mail = !r.mail ? tr('invite.notMailed') : r.mail.sent ? tr('invite.mailed', { email }) : tr('invite.mailFailed', { reason: r.mail.error || '' });
      return `${tr('invite.created', { email, list: accessList(r.invite.access), date: r.invite.expires_at })}\n${mail}\n\n${tr('invite.linkWarn')}\n${r.url}`;
    }
    case 'list_invites': {
      const list = await listInvites();
      if (!list.length) return tr('invite.empty');
      return list.map((i) => `- #${i.id} ${i.email} · ${tr(`invite.st.${i.status}`)} · ${i.role === 'admin' ? roleLabel('none') : accessList(i.access)}${i.status === 'pending' ? ` · ${i.expires_at}` : ''}`).join('\n');
    }
    case 'get_stats':
      return statsText(await getStats({ workspace: a.workspace, site: a.site, days: a.days }));
    case 'revoke_invite': {
      const id = Number(a.id);
      if (!Number.isInteger(id)) throw new CliError(tr('err.missingParam', { name: 'id' }));
      await revokeInvite(id);
      return tr('invite.revoked', { id });
    }
    default:
      throw new CliError(tr('err.unknownTool', { name }));
  }
}

function runMcp() {
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && typeof msg === 'object' && ('result' in msg || 'error' in msg)) return; // respuesta del cliente: ignorar
      return fail(msg && msg.id !== undefined ? msg.id : null, -32600, 'Invalid Request');
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    const { method, params = {} } = msg;
    try {
      switch (method) {
        case 'initialize': {
          const req = params && params.protocolVersion;
          return reply(msg.id, {
            protocolVersion: PROTOCOLS.includes(req) ? req : PROTOCOLS[0],
            capabilities: { tools: {} },
            serverInfo: { name: 'mirage', version: VERSION },
            instructions: tr('mcp.instructions', { url: getConfig().url }),
          });
        }
        case 'ping':
          return hasId && reply(msg.id, {});
        case 'tools/list':
          return reply(msg.id, { tools: buildTools() });
        case 'tools/call': {
          let text, isError = false;
          try {
            text = await callTool(params.name, params.arguments || {});
          } catch (e) {
            isError = true;
            text = `Error: ${e.message}`;
            if (!(e instanceof CliError)) log('[mirage mcp]', e.stack || e);
          }
          return reply(msg.id, { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
        }
        default:
          if (method.startsWith('notifications/')) return;
          if (hasId) return fail(msg.id, -32601, `Method not found: ${method}`);
      }
    } catch (e) {
      log('[mirage mcp]', e.stack || e);
      if (hasId) fail(msg.id, -32603, e.message || 'Internal error');
    }
  }

  log(tr('mcp.ready', { version: VERSION, url: getConfig().url }));
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set();
  let toolQueue = Promise.resolve();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return fail(null, -32700, 'Parse error');
    }
    const msgs = Array.isArray(msg) ? msg : [msg];
    for (const m of msgs) {
      // tools/call se ejecutan en serie (en orden de llegada); el resto responde al instante
      const p = m && m.method === 'tools/call' ? (toolQueue = toolQueue.then(() => handle(m))) : handle(m);
      const t = p.finally(() => pending.delete(t));
      pending.add(t);
    }
  });
  rl.on('close', async () => {
    await Promise.allSettled([...pending]);
    process.exit(0);
  });
}

// ───────────────────────── main ─────────────────────────

async function main() {
  const { pos, opts } = parseArgs(process.argv.slice(2));
  const cmd = pos.shift();
  // `pull --version n` es el número de versión a descargar, no la versión de la CLI
  if (cmd !== 'pull' && (opts.version || opts.v || cmd === 'version')) return console.log(VERSION);
  if (!cmd || cmd === 'help' || opts.help || opts.h) {
    if (!cmd && !opts.help && !opts.h) {
      process.stderr.write(help() + '\n');
      process.exitCode = 1;
      return;
    }
    return console.log(help());
  }
  const ws = strOpt(opts, 'workspace') ?? strOpt(opts, 'w');
  if (ws !== undefined) DEFAULT_WS = ws.trim() || '~';
  if (DEFAULT_WS && DEFAULT_WS !== '~' && !SLUG_RE.test(DEFAULT_WS)) throw new CliError(tr('err.wsSlug', { ws: DEFAULT_WS }));
  switch (cmd) {
    case 'login':
      return cmdLogin(opts);
    case 'logout':
      return cmdLogout();
    case 'whoami':
      return cmdWhoami();
    case 'publish':
    case 'deploy':
      return cmdPublish(pos, opts);
    case 'list':
    case 'ls':
      return cmdList(opts);
    case 'files':
      return cmdFiles(pos);
    case 'versions':
      return cmdVersions(pos, opts);
    case 'rollback':
      return cmdRollback(pos, opts);
    case 'rm':
    case 'delete':
      return cmdRm(pos, opts);
    case 'open':
      return cmdOpen(pos);
    case 'pull':
      return cmdPull(pos, opts);
    case 'workspaces':
    case 'workspace':
    case 'ws':
      return cmdWorkspaces(pos, opts);
    case 'invite':
      return cmdInvite(pos, opts);
    case 'invites':
      return cmdInvites(pos, opts);
    case 'stats':
      return cmdStats(pos, opts);
    case 'tag':
      return cmdTag(pos, opts);
    case 'tags':
      return cmdTags(pos, opts);
    case 'note':
      return cmdNote(pos, opts);
    case 'mcp':
      return runMcp();
    default:
      throw new CliError(tr('err.unknownCommand', { cmd }));
  }
}

main().catch((e) => {
  if (e instanceof CliError) log(`Error: ${e.message}`);
  else log(tr('err.unexpectedError', { e: e && e.stack ? e.stack : e }));
  process.exit(e && e.code && Number.isInteger(e.code) ? e.code : 1);
});
