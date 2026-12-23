# Contrato interno backend ↔ frontend

Runtime: Node 24+, TypeScript ejecutado con type-stripping nativo (SIN build).
Reglas TS: solo sintaxis "erasable" (nada de enum, namespace, parameter properties); imports relativos con extensión `.ts`; `import type` para tipos.
Deps: `hono`, `@hono/node-server`, `fflate`. DB: `node:sqlite` (DatabaseSync). Hash: `crypto.scrypt`.
Env: `PORT` (3000), `DATA_DIR` (/data), `SECRET` (HMAC), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `PUBLIC_URL` (p.ej. https://mirage.example.com), `MAX_UPLOAD_MB` (100).

## Tipos compartidos (`src/types.ts`, lo escribe backend)
```ts
export type User = { id: number; email: string; name: string; role: 'admin' | 'user'; created_at: string };
export type Site = { id: number; slug: string; owner_id: number; owner_email?: string; title: string;
  visibility: 'public' | 'password'; sandbox: boolean; size: number; files: number; updated_at: string };
export type ApiToken = { id: number; name: string; prefix: string; last_used: string | null; created_at: string };
```

## Vistas (`src/views/*.ts`, las escribe frontend) — funciones puras que devuelven string HTML completo
```ts
// src/views/index.ts re-exporta todo
loginPage(opts: { error?: string; next?: string }): string
dashboardPage(opts: { user: User; sites: Site[]; publicUrl: string }): string     // GET /
settingsPage(opts: { user: User; section: SettingsSection; tokens: ApiToken[]; publicUrl: string }): string  // GET /settings[/<sección>]
adminPage(opts: { user: User; users: User[]; sites: Site[]; publicUrl: string }): string  // GET /admin
sitePasswordPage(opts: { slug: string; title: string; error?: boolean }): string  // GET /s/:slug/ cuando protegido
notFoundPage(): string
```
Assets estáticos servidos por backend en `/static/*` desde `public/` (`/static/app.css`, `/static/app.js`, `/static/fflate.min.js`).
Escapar SIEMPRE con helper `esc()` (en `src/views/html.ts`).

## Rutas HTML (backend)
- `GET /login`, `POST /login` (form: email, password, next) → cookie `sid` → redirect `/`
- `POST /logout` → redirect `/login`
- `GET /` (requiere sesión) dashboard; `GET /settings[/<sección>]` (`/tokens` → 301); `GET /admin` (solo admin)
- `GET /s/:slug` → 301 `/s/:slug/`; `GET /s/:slug/*` sirve archivos; `POST /s/:slug/__auth` (form: password) → cookie + redirect `/s/:slug/`
- `GET /mirage` (alias `/pdocs`) sirve `cli/mirage.mjs` (CLI de un archivo); `GET /install.sh` (y alias `/cli.sh`) sirve `cli/install.sh`

## API JSON (backend). Auth: cookie `sid` (+ header `Origin` debe coincidir con host en métodos no-GET) o `Authorization: Bearer <token>`
Errores: `{ error: string }` con status adecuado.
- `GET  /api/me` → `{ user }`
- `GET  /api/sites` → `{ sites: Site[] }` (admin: todos)
- `POST /api/sites/:slug/deploy` body = zip (`application/zip`) o html (`text/html`); query opcional `?title=` → `{ site: Site, url: string }`. Crea el sitio si no existe (slug libre) o lo reemplaza (si eres dueño o admin). Slug: `^[a-z0-9][a-z0-9-]{0,62}$`. 409 si es de otro.
- `PATCH /api/sites/:slug` JSON `{ title?, visibility?, password?, sandbox? }` (sandbox solo admin) → `{ site }`
- `DELETE /api/sites/:slug` → `{ ok: true }`
- `GET  /api/sites/:slug/files` → `{ files: {path,size}[] }`
- `GET  /api/tokens` → `{ tokens }`; `POST /api/tokens` JSON `{ name }` → `{ token: string (mostrar una vez), tokens }`; `DELETE /api/tokens/:id`
- Admin: `GET /api/users`; `POST /api/users` JSON `{ email, name, password, role }`; `PATCH /api/users/:id` JSON `{ password?, role?, name? }`; `DELETE /api/users/:id` (borra también sus sitios)
- `POST /api/me/password` JSON `{ current, password }`

## MCP remoto (`src/mcp.ts`)
- `POST /mcp` (header `Authorization: Bearer pd_…`) o `POST /mcp/<token>` (para clientes sin headers, p.ej. conector de claude.ai). Nunca usa la cookie del panel.
- Streamable HTTP *stateless*: cada POST es un mensaje JSON-RPC (o lote) y la respuesta es JSON; notificaciones → 202. `GET /mcp` → 405.
- Herramientas: `publish_html {html, slug?, title?}`, `publish_files {files:[{path, content, encoding?:'utf8'|'base64'}], slug?, title?}`, `list_sites`, `list_files {slug}`, `update_site {slug, title?, visibility?, password?}`, `delete_site {slug}`.
- Comparte la lógica con la API vía `src/sites.ts` (`publishSite`, `updateSite`, `deleteSite`, `listSiteFiles`) y `buildFileMapFromEntries` en `src/deploy.ts`.

## CLI `mirage` (`cli/mirage.mjs`)
Archivo único sin dependencias (Node ≥ 20). Config en `~/.config/mirage/config.json` (lee `~/.config/public-docs/config.json` si no existe); `MIRAGE_URL`/`MIRAGE_TOKEN` (o `DOCS_URL`/`DOCS_TOKEN`) tienen prioridad. `mirage mcp` arranca un servidor MCP stdio con `publish_path`, `publish_html`, `list_sites`, `update_site`, `delete_site`.

---
# v1 (rama `v1`) — cambios sobre lo anterior

## Configuración: `src/config.ts` (ya existe; importarlo, no duplicar)
`VERSION, PORT, PUBLIC_URL, APP_NAME, SUPPORT_URL, SHOW_SUPPORT, MAX_UPLOAD_MB, MAX_VERSIONS, EXPIRY_OPTIONS, DEFAULT_EXPIRY, isExpiry`.
`src/auth.ts` re-exporta `PUBLIC_URL` desde config (compatibilidad). Las vistas importan `APP_NAME`, `SUPPORT_URL`, `SHOW_SUPPORT`, `VERSION` directamente de `../config.ts`.

## Tipo `Site` (campos nuevos)
```ts
expires_at: string | null;   // ISO UTC; null = nunca
views: number;               // navegaciones HTML contadas
last_view_at: string | null;
versions: number;            // versiones anteriores guardadas (0..MAX_VERSIONS)
```

## API nueva / cambios
- `POST /api/sites/:slug/deploy?title=&expires=` — `expires` ∈ `never|1h|1d|7d|30d` (por defecto `DEFAULT_EXPIRY` al crear; al re-publicar sin `expires` se conserva la expiración actual). Acepta además `text/markdown` (o cuerpo que no es zip/html con nombre `.md` vía `?filename=x.md`) → se guarda como `index.md`. Al re-publicar, el contenido anterior se guarda como versión.
- `PATCH /api/sites/:slug` acepta además `{ expires: 'never'|'1h'|'1d'|'7d'|'30d' }` (relativo a ahora).
- `GET /api/sites/:slug/versions` → `{ versions: [{ n, size, files, created_at }] }` (más reciente primero).
- `POST /api/sites/:slug/rollback/:n` → `{ site }` (la versión actual pasa a ser una versión más; la `n` pasa a ser la actual).
- `GET /healthz` → `200 {"ok":true,"version":"1.0.0"}` (sin auth).
- `GET /mirage` y `GET /install.sh`: el servidor sustituye la URL por defecto en la línea `const DEFAULT_URL = '…';` (cli/mirage.mjs) y `BASE_URL="${MIRAGE_URL:-…}"` (cli/install.sh) por `PUBLIC_URL` de la instancia. NO cambiar el formato de esas líneas.

## Servido `/s/:slug/*`
- Sitio expirado (`expires_at <= now`) → **410** con `gonePage()` (vista nueva). Un barrido horario borra sus archivos, versiones y fila.
- Directorio → `index.html`; si no existe → `index.md` → `README.md` (renderizados). Archivo `.md` → HTML renderizado (`src/markdown.ts`, plantilla autocontenida con CSS inline claro/oscuro, TOC, highlight). `?raw` → texto plano.
- Cada respuesta 200 de documento HTML (incluido md renderizado) a GET de navegación (`Sec-Fetch-Dest: document` o, si falta, Accept con text/html) incrementa `views` y `last_view_at`. Sin cookies, sin IPs.

## Vistas nuevas / cambios (frontend)
- `gonePage(): string` (410, autocontenida con CSS inline, identidad Mirage, "Este mirage se desvaneció").
- Layout del panel: sidebar con navegación, botón "Invítame un café" (si `SHOW_SUPPORT`) sobre el menú de cuenta (tema, versión, cerrar sesión). Si `SUPPORT_URL` es `https://ko-fi.com/<id>`, el botón abre el panel embebible de Ko-fi en un iframe de su origen (`KOFI_EMBED_URL`); **nunca** se carga el script de Ko-fi en el panel. Nada de esto aparece en `/s/*`.
- Tipografía: escala en rem (texto regular 16px, mínimo 13px), breakpoints en em, controles ≥40px (44px con puntero táctil).
- Vista previa en panel: `<iframe sandbox="allow-scripts allow-forms allow-popups" src="/s/<slug>/">` — SIEMPRE con atributo `sandbox` SIN `allow-same-origin` (el panel comparte origen con los sitios).

## MCP (remoto y stdio)
- Nueva herramienta `publish_markdown { markdown, slug?, title?, expires? }`.
- `publish_html`, `publish_files` (remoto) y `publish_path` (stdio) aceptan `expires?`.
- Nuevas: `list_versions { slug }`, `rollback_site { slug, n }`.

## CLI
- `mirage publish <ruta> --expires 7d`; `.md` suelto → `text/markdown`; `mirage versions <slug>`; `mirage rollback <slug> <n>`.
- Detalle (`VERSION = '1.0.0'`): `publish` valida `--expires` (`never|1h|1d|7d|30d`) y lo manda como `?expires=`; un `.md`/`.markdown` suelto se sube tal cual con `Content-Type: text/markdown` y `?filename=<nombre>`. `versions <slug> [--json]` muestra N, FECHA, TAMAÑO, ARCHIVOS. `rollback <slug> <n> [-y]` pide confirmación si hay TTY. `list` añade EXPIRA (relativo, `—` = nunca, `expirado`), VISTAS y VERS.
- MCP stdio (`mirage mcp`, serverInfo `mirage`): `publish_path {path, slug?, title?, password?, expires?}`, `publish_html {html, slug?, title?, expires?}`, `publish_markdown {markdown, slug?, title?, expires?}`, `list_sites`, `update_site`, `delete_site`, `list_versions {slug}`, `rollback_site {slug, n}`.
- Pruebas de humo: `npm test` (`test/smoke.test.ts`) arranca el servidor real con un `DATA_DIR` temporal.

# i18n (rama `i18n`) — español e inglés

## Diccionarios (`src/i18n/`)
- `en.ui.ts` / `es.ui.ts`: panel (vistas + claves `ui.*` que recibe `public/app.js`). `en.server.ts` / `es.server.ts`: errores de la API (`err.*`) y textos del MCP remoto (`mcp.*`).
- `en` es la referencia; los demás idiomas declaran `satisfies Record<keyof typeof en, string>` y una prueba (`test/i18n.test.ts`) exige el mismo conjunto de claves en todos.
- `index.ts`: `LOCALES`, `type Locale`, `isLocale`, `DEFAULT_LOCALE`, `t(locale, key, params?)` (interpolación `{param}`; si falta la clave usa `en`, y si tampoco existe devuelve la clave), `tp(locale, base, count, params?)` (plurales `<base>.one` / `<base>.other` con `Intl.PluralRules`), `negotiate(acceptLanguage)` (q-values; `null` si ningún idioma encaja), `clientMessages(locale)`, `keysOf(locale)`.

## Cómo se resuelve el idioma de cada petición (`resolveLocale` en `src/server.ts`, queda en `c.get('locale')`)
- **Token** (`Authorization: Bearer`, `/mcp`, `/mcp/<token>`; CLI, MCP, scripts): `Accept-Language` → `user.locale` → `DEFAULT_LOCALE`.
- **Sesión** (cookie `sid`, panel): `user.locale` → `Accept-Language` → `DEFAULT_LOCALE`.
- **Sin sesión** (login): cookie `lang` → `Accept-Language` → `DEFAULT_LOCALE`.
- `DEFAULT_LOCALE` (env): `es` | `en`, por defecto `es`. Un valor no soportado avisa en el log y usa `es`.

## API
- `users.locale` (`TEXT NULL`; `NULL` = automático). `User` gana `locale: string | null`. `GET /api/me` → `{ user, locale }` (`locale` = idioma resuelto de la petición).
- `PATCH /api/me { locale: 'es' | 'en' | null }` → `{ user }`. Guarda la preferencia y pone (o borra con `null`) la cookie `lang` (1 año) para que el login también salga en ese idioma. Idioma inválido → 400 `err.invalidLocale`.
- **Errores**: todas las respuestas de error JSON son `{ error: string, code: string }`. `error` es el texto traducido al idioma de la petición; `code` es la clave estable (`err.slugTaken`, `err.siteNotFound`, `err.tooLarge`…), útil para que los clientes no dependan del texto. Los clientes que solo leen `error` siguen funcionando.
- `DeployError(key, params?, status?)` (`src/deploy.ts`): `message` es la clave `err.*`; se traduce al responder (`app.onError` en la API y `tools/call` en el MCP).

## MCP remoto
- `tools/list`, `initialize.instructions`, los textos de resultado y los errores salen en el idioma de la petición (normalmente `Accept-Language` del cliente; si no lo manda, `user.locale` → `DEFAULT_LOCALE`). Los nombres de herramienta, los esquemas y `serverInfo.name = 'mirage'` no cambian entre idiomas.

## CLI (`cli/mirage.mjs`)
- Diccionario `MESSAGES = { en, es }` dentro del propio archivo (sigue siendo un solo archivo sin dependencias). Idioma: `MIRAGE_LANG` > `LC_ALL` > `LC_MESSAGES` > `LANG`; si empieza con `es` → español, si no → inglés.
- Envía `Accept-Language: <idioma>` en todas las peticiones, así los errores del servidor llegan en el mismo idioma.
- Se traducen ayuda, mensajes, confirmaciones (`[s/N]` / `[y/N]`; ambos aceptan `s/si/sí/y/yes`), cabeceras de tabla y errores. `mirage mcp` (stdio) describe sus herramientas en el idioma de la CLI.
- `const DEFAULT_URL = '…';` conserva su formato exacto (el servidor reescribe esa línea al servirla).

## Páginas públicas de `/s/*` (contraseña, 404, 410)
- `publicLocale(c)` en `src/serve.ts`: idioma ya resuelto por el panel si existe; si no, cookie `lang` > `Accept-Language` > `DEFAULT_LOCALE`. Claves `public.*` en los diccionarios `ui`. Responden con `Content-Language` y `Vary: Accept-Language, Cookie`. El contenido publicado (incluido el Markdown renderizado) no se traduce.

## Cómo agregar un idioma (p. ej. `pt`)
1. Copia `src/i18n/en.ui.ts` → `pt.ui.ts` y `src/i18n/en.server.ts` → `pt.server.ts`; traduce los valores y deja `satisfies Record<keyof typeof en, string>` (importando `en` con `import type`).
2. En `src/i18n/index.ts`: impórtalos, agrégalos a `DICTS`, añade `'pt'` a `LOCALES` y su nombre a `LOCALE_NAMES`.
3. En `cli/mirage.mjs`: añade `pt: { … }` a `MESSAGES` con las mismas claves que `en`, y ajusta `detectLang()`.
4. `npm test` comprueba que las claves coinciden.

# Seguridad (rama `hardening`)

## Aislamiento de sitios
- Los sitios se sirven en el mismo origen que el panel. Por eso **todo** sitio lleva `Content-Security-Policy: sandbox …; form-action 'self'` (sin `allow-same-origin` → origen opaco), salvo que la fila tenga `sandbox=0` **y** su dueño sea admin (`effectiveSandbox` en `db.ts`). Si el dueño deja de ser admin, el sandbox vuelve solo.
- `PATCH /api/sites/:slug {sandbox:false}` → 403 `err.sandboxOwnerNotAdmin` si el dueño no es admin. `Site.owner_role` llega al panel para deshabilitar el switch.
- `GET /s/*` con `Service-Worker: script` → 403 (ningún sitio registra service workers).
- `Referrer-Policy: no-referrer-when-downgrade` en sitios a propósito; cookie de contraseña de sitio `SameSite=None` (con `Secure`) a propósito: el documento en sandbox es cross-origin para sus propios assets.
- Limitación conocida: en sandbox el navegador no manda `Referer`, así que `refererRedirect` (rutas absolutas `/style.css`) no aplica; los sitios deben usar rutas relativas.

## Panel
- CSP: `default-src 'self'; script-src 'self' '<hash de THEME_SCRIPT>'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self' https://ko-fi.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`. Ningún otro `<script>` inline: datos vía `<script type="application/json">`.
- `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`, y `Strict-Transport-Security` cuando `PUBLIC_URL` es https.
- `?next=` del login: solo rutas internas (`safeNext`: sin espacios/controles/backslash y mismo origen).

## Límites (`src/ratelimit.ts`, en memoria)
- Login: 10 fallos/15 min por IP y 5 por cuenta → 429 `login.tooManyAttempts` (+ `Retry-After`). Un login correcto limpia el contador de la cuenta.
- Contraseña de sitio: 20 fallos/15 min por IP+slug → 429 `public.password.tooMany`.
- IP: `X-Forwarded-For` solo con `TRUST_PROXY=1`.
- scrypt: máx. 2 simultáneos. Descompresión de zips: máx. 2. Deploys: máx. 2. Batch MCP: en serie, máx. 20 mensajes.
- Contraseñas de usuario: mínimo 8 (`MIN_PASSWORD`).

## Tokens
- Un token (Bearer o `/mcp/<token>`) **no** puede usar `/api/tokens*`, `/api/users*`, `/api/me/password` ni `PATCH /api/me` → 403 `err.sessionRequired`. Solo sitios y `GET /api/me`. Alcance `publish`: ver «Cuentas».
- `POST /api/me/password {…, revokeTokens: true}` borra también todos los tokens del usuario.
- El log de peticiones recorta `/mcp/<token>` a `/mcp/pd_xxxxx…`.

# Cuentas (perfil, avatares, usuarios desactivados, alcance de tokens, mirage-admin)

## Tipos
- `User` gana `disabled: boolean` y `avatar: string | null` (`"<id>:<color>"`; `null` = avatar determinista por id).
- `ApiToken` gana `scope: 'full' | 'publish'` y `expires_at: string | null` (ISO UTC; `null` = sin caducidad). `type TokenScope`.
- Columnas: `users.disabled` (0/1), `users.avatar`, `api_tokens.scope` (por defecto `'full'`), `api_tokens.expires_at`.

## Perfil — `PATCH /api/me` (solo sesión)
- Body (todo opcional): `{ name?, email?, currentPassword?, avatar?, locale? }` → `{ user }`.
- `name`: texto libre, se recorta a 100. `avatar`: `"<id>:<color>"` válido o `null` → si no, 400 `err.invalidAvatar`.
- `email`: formato `x@y` (≤254) → si no, 400 `err.invalidEmail`. Si cambia (sin distinguir mayúsculas) exige `currentPassword`:
  falta → 400 `err.emailNeedsPassword`; incorrecta → 400 `err.wrongCurrentPassword`; ya existe → 409 `err.userExists`. Se guarda en minúsculas.
- Un token no puede usar `PATCH`/`POST` en `/api/me*` → 403 `err.sessionRequired` (`GET /api/me` sí; con token añade `scope`).

## Avatares (`src/views/avatars.ts`)
- 10 dibujos SVG propios (viewBox `0 0 40 40`, `currentColor`): formales `arch`, `facets`, `ripples`; semiserios `summit`, `planet`,
  `bird`; divertidos `cat`, `robot`, `ghost`, `cactus`. 8 colores: `violet blue teal green amber orange rose slate`, cada uno con
  fondo/figura en claro y en oscuro (≥ 3:1, comprobado en `test/account.test.ts`).
- Exporta `AVATARS`, `AVATAR_COLORS`, `isAvatar(v)`, `defaultAvatar(userId)` (hash estable; el mismo en `app.js`),
  `resolveAvatar(user)`, `avatarSvg(user, size)` (→ `<span class="av" data-avc="…">…</span>`), `avatarCss()`.
- El layout del panel inserta `<style id="avatar-css">` (paleta, única fuente de verdad) y `<script type="application/json" id="avatars">`
  (`{ avatars, colors }`) para que `app.js` pinte la lista de usuarios y la vista previa del selector.
- UI: botón de cuenta de la barra lateral, lista de usuarios (admin) y panel **Perfil** en Tokens → Cuenta (radios nativos:
  flechas, foco visible, `aria-label` traducido).

## Usuarios desactivados
- `PATCH /api/users/:id { disabled: true|false }` (admin, solo sesión). Al desactivar se borran sus sesiones; sus tokens dejan de
  valer (`getSessionUser`/`getApiTokenAuth` filtran `disabled = 0`) pero no se borran, así que vuelven a valer al reactivar.
  Sus sitios siguen en línea.
- Guardas: a uno mismo → 400 `err.cantDisableSelf`; al último admin activo → 400 `err.lastAdmin`. Degradar y borrar cuentan
  solo admins activos (`countActiveAdmins()`); un admin desactivado se puede degradar/borrar libremente.
- Login: si la contraseña es correcta y la cuenta está desactivada → 403 con `login.disabled`; si es incorrecta, el mensaje
  genérico de siempre (no revela qué cuentas existen ni su estado).

## Tokens: alcance y caducidad
- `POST /api/tokens { name, scope?: 'full'|'publish', expires?: '30d'|'90d'|'1y'|'never' }` → 201 `{ token, tokens }`.
  Por defecto `full` y `never` (compatibilidad con CLI/scripts); el diálogo del panel preselecciona **Solo publicar** y 90 días.
  Valores inválidos → 400 `err.invalidField {field:'scope'}` / `err.invalidTokenExpires`.
- Token caducado → 401 `err.invalidToken` (API y MCP). Los caducados se purgan al arrancar y cada hora.
- **`publish`**: la petición actúa como usuario normal (`role: 'user'`) aunque el dueño sea admin → solo ve y publica en sus
  propios sitios. Permitido: cualquier `GET`/`HEAD` de la API y `POST /api/sites/:slug/deploy`. Todo lo demás → 403
  `err.tokenScope` (lista blanca: los endpoints nuevos quedan cerrados por defecto). MCP: `update_site`, `delete_site` y
  `rollback_site` no aparecen en `tools/list` y al llamarlas devuelven `isError` con `err.tokenScope` traducido.
- Middleware: `c.get('tokenScope')` (`'full' | 'publish' | undefined` con sesión). `auth.ts`: `bearerAuth(c)`, `scopedUser(auth)`.

## Apagado ordenado
- `SIGTERM`/`SIGINT`: `server.close()`, espera hasta 10 s a que terminen las peticiones que modifican algo (contador de
  peticiones no-GET en curso), `db.close()` y `exit(0)`. Una segunda señal sale de inmediato.

## `mirage-admin` (`src/admin.ts`; en la imagen `/usr/local/bin/mirage-admin`)
- `docker exec <contenedor> mirage-admin <comando>`; el envoltorio (`mirage-admin.sh`) hace `cd /app` y baja al uid 1001 con
  `setpriv` si entra como root. Desde el código: `DATA_DIR=… node src/admin.ts <comando>`. Funciona con el servidor en marcha (WAL).
- `reset-password <email> [--password X]`: genera una de 24 caracteres si no se indica (se imprime una vez), cierra sus sesiones.
  Si la cuenta está desactivada, lo avisa (no la reactiva).
- `create-admin <email> [--password X]`, `enable <email>`, `list-users`, `help`.
- `backup <archivo.tgz>`: `VACUUM INTO` a un temporal en `DATA_DIR/tmp` + `tar -czf` de esa copia (`db.sqlite`) con `sites/`,
  `versions/`, `trash/` (si existe) y `secret`; escribe a `<archivo>.partial-<pid>` y renombra.
- Idioma: `MIRAGE_LANG` > `LC_ALL` > `LC_MESSAGES` > `LANG` (es/en); si no, `DEFAULT_LOCALE`. Salida: 0 ok, 1 error, 2 comando desconocido.
- `deploy/vps/deploy.sh`: antes de `docker rm`, si el contenedor existe, `mirage-admin backup /data/backups/pre-deploy-<ts>.tgz`
  (fallo → aviso y sigue) y conserva las 5 más recientes.
- i18n: claves en `src/i18n/{en,es}.account.ts` (`madmin.*`, `profile.*`, `avatar.*`, `tokens.scope*`, `ui.*`…).

# Sitios: papelera, caducidad, descargas, cuotas, renombrar y transferir

## Papelera (`TRASH_DAYS`, por defecto 7; 0 = borrar al instante)
- Borrar (API, MCP, CLI `rm`), caducar o borrar al dueño manda el sitio a la papelera: `deleted_at`, `deleted_reason` (`user`|`expired`|`admin`), `deleted_slug` = slug original y `slug` = `~<id>` (libera el slug; `~` no pasa `SLUG_RE`). Archivos → `DATA_DIR/trash/<id>/{current,versions}`.
- Todas las consultas normales excluyen `deleted_at IS NOT NULL`; la papelera no cuenta para la cuota.
- Barrido horario (y al arrancar): caducados → papelera; papelera con más de `TRASH_DAYS` → purga (fila + archivos). Carpetas en `sites/` sin fila viva → papelera (nunca se borran).
- API: `GET /api/trash` → `{trash, days}` (propios; admin ve todo). `POST /api/trash/:id/restore {slug?, expires?}` (409 `err.slugTaken` si el slug original está ocupado → reintentar con otro). `DELETE /api/trash/:id` purga.
- Borrar un usuario: sus sitios pasan a la papelera a nombre del admin que lo borra (`trashUserSites`), así la cascada no se los lleva.

## Caducidad
- `expires` (deploy `?expires=`, `PATCH`, MCP, CLI `--expires`) acepta las palabras clave (`never`, `1h`, `1d`, `7d`, `30d`) **o** una fecha ISO 8601 futura de hasta 1 año (`err.expiresPast`, `err.expiresTooFar`).
- Panel: insignia "Caduca en …" (ámbar si quedan < 24 h) y acción *Extender* (1 d / 7 d / 30 d / nunca / fecha personalizada).

## Descargar
- `GET /api/sites/:slug/download[?v=<n>]` → zip en streaming (`<slug>.zip` / `<slug>-v<n>.zip`). Dueño o admin. CLI: `mirage pull <slug> [-o dir] [--version n]`.

## Cuotas
- `DEFAULT_QUOTA_MB`, `DEFAULT_MAX_SITES` (vacío/0 = sin límite); por usuario `users.quota_mb` / `users.max_sites` (null = el de por defecto) vía `PATCH /api/users/:id {quota_mb, max_sites}`.
- Uso = tamaño de sitios vivos + sus versiones. Pasarse → 413 `err.quotaExceeded`; sitio nuevo sobre el máximo → 403 `err.maxSites`. Lo que no aumenta el uso se permite aunque ya se esté por encima.
- `GET /api/me` incluye `usage: {bytes, sites, quota_bytes, max_sites}`; `/api/users` incluye el uso de cada uno. Medidor en la barra lateral.

## Renombrar y transferir
- `PATCH /api/sites/:slug {slug}`: mueve contenido y versiones y guarda el slug anterior en `slug_redirects`. `/s/<anterior>/<ruta>?q` → 301 a `/s/<nuevo>/<ruta>?q`. `Site.redirects` lista los anteriores.
- Un slug anterior queda reservado para el dueño de ese sitio (o un admin): otro usuario recibe 409 `err.slugReserved`. Si el dueño lo usa para otro sitio, la redirección se libera. `DELETE /api/sites/:slug/redirects/:old` la libera explícitamente.
- `PATCH /api/sites/:slug {owner_id}` (solo admin): valida cuota y máximo del destinatario. El sandbox efectivo se recalcula con el rol del nuevo dueño.
- Panel: en Ajustes del sitio, campo *Dirección* y, en /admin, selector *Dueño* (con confirmación); lista de direcciones anteriores con *Liberar*.

# Workspaces

Espacios compartidos. Solo el admin los crea, los renombra, les pone límites, los borra y gestiona sus miembros.

## Modelo
- Tablas `workspaces(id, slug, name, quota_mb, max_sites)` y `workspace_members(workspace_id, user_id, role)`. `role` es `owner`, `editor` o `viewer`.
- Columna `sites.workspace_id`, con `ON DELETE SET NULL`.
- El `slug` de un sitio de workspace guarda la referencia completa `"<ws>/<nombre>"`.
  - Carpetas: `sites/<ws>/<nombre>` y `versions/<ws>/<nombre>`.
  - Cookie de contraseña: `site_<ws>__<nombre>`, con `Path=/s/<ws>/<nombre>/`.
  - `Site.name` es el nombre sin prefijo. `Site.workspace` es `{id, slug, name}`, o `null` si el sitio es personal.
- El primer segmento de `/s/` lo comparten los sitios personales, los workspaces y las redirecciones, y nunca se repite entre ellos. Por eso `/s/a/b` es el sitio `b` del workspace `a`, o el archivo `b` del sitio personal `a`.
- Permisos:
  - `view`: lector o superior. Ver, versiones, archivos y descargar.
  - `edit`: editor o superior. Publicar, ajustes, rollback y renombrar.
  - `delete`: dueño. Borrar, papelera y mover a otro espacio.
  - El admin puede todo. Quien no es miembro recibe 404.
- Si un no admin publica o hace rollback, el sitio vuelve al sandbox.
- Cuotas: un sitio de workspace cuenta para el workspace (`workspaces.quota_mb`/`max_sites`, o los valores de la instancia), no para quien lo creó.
- Renombrar un workspace: las URLs viejas responden 301 y el prefijo viejo queda reservado mientras existan esas redirecciones.
- Borrar un workspace: sus sitios van a la papelera del admin y se restauran como personales.
- Borrar un usuario: los sitios de workspace que creó se quedan en el workspace y pasan a nombre del admin.

## API
- `/api/sites/:slug/*` acepta la referencia codificada (`equipo%2Fdemo`), o el nombre con `?workspace=equipo`.
- `GET /api/sites` devuelve todos los visibles. `?workspace=<ws>` filtra por workspace y `?workspace=~` deja solo los personales.
- `PATCH /api/sites/:slug {workspace: '<ws>'|null, slug: '<nombre>'}` mueve el sitio o lo renombra.
- `GET /api/workspaces`. `POST /api/workspaces {slug,name}` (admin).
- `GET|PATCH|DELETE /api/workspaces/:ws`. `PATCH` acepta `{name, slug, quota_mb, max_sites}`.
- `GET|PUT /api/workspaces/:ws/members`. `PUT` acepta `{email|user_id, role}`.
- `DELETE /api/workspaces/:ws/members/:userId`.
- Un token `publish` solo puede hacer GET y deploy, y actúa como usuario normal.
- `/api/me` incluye `workspaces`.

## MCP
- Remoto (`src/mcp.ts`) y stdio (`mirage mcp`, vía la API HTTP): `workspace` opcional (slug) en `publish_html`, `publish_markdown`,
  `publish_files` / `publish_path`, `list_files` (solo remoto), `list_versions`, `rollback_site`, `update_site`, `delete_site`.
  Se resuelve con `siteRef(slug, workspace)`; `slug` también puede venir como `"ws/nombre"`; `"~"` = personal. Con
  `MIRAGE_WORKSPACE` definido, el stdio lo usa por defecto.
- `list_sites {workspace?}` filtra (`visibleSites(user, ws)`; `"~"` = solo personales) y cada línea muestra el workspace.
  Workspace inexistente o ajeno → error `err.workspaceNotFound`.
- `update_site`: `new_slug` (renombrar) y `move_to_workspace` (slug, o `"~"`/`null` = a lo personal) →
  `updateSite(user, ref, {slug, workspace})`; la URL vieja redirige (el resultado lo dice).
- Nuevas: `list_workspaces` (también con token `publish`: nombre, slug, mi rol, sitios, miembros y `${PUBLIC_URL}/s/<ws>/`);
  solo admin y en `FULL_ONLY_TOOLS` (un token `publish` no las ve): `create_workspace {slug, name?}`,
  `set_workspace_member {workspace, email, role}`, `remove_workspace_member {workspace, email}`,
  `delete_workspace {workspace}` (la descripción advierte que sus sitios van a la papelera). Un no admin recibe `err.adminOnly`.
- Las publicaciones devuelven la URL completa (`siteUrl(ref)`, p. ej. `…/s/equipo/demo/`).
- i18n: `mcp.prop.workspace*`, `mcp.prop.{newSlug,moveToWorkspace,wsSlug,wsName,wsRef,memberEmail,memberRole}`,
  `mcp.tool.{listWorkspaces,createWorkspace,setWorkspaceMember,removeWorkspaceMember,deleteWorkspace*}`, `mcp.res.*`
  en `src/i18n/{en,es}.server.ts`; la CLI tiene sus propias claves en `cli/mirage.mjs`.

## CLI
- Opción global `-w, --workspace <ws>` (o `MIRAGE_WORKSPACE`; `~` = personal) para `publish`/`deploy`, `list`, `files`,
  `versions`, `rollback`, `rm`, `open` y `pull`: el slug se convierte en la referencia `ws/nombre` y va codificada
  (`/api/sites/equipo%2Fdemo/...`). Un slug `equipo/demo` funciona sin `-w`. `pull` usa `nombre` como carpeta por defecto.
- `mirage list -w <ws>` → `GET /api/sites?workspace=<ws>`; la columna SLUG muestra la referencia (`equipo/demo`).
- `mirage workspaces` | `ws` | `ws ls` [`--json`]: SLUG, NOMBRE, ROL, SITIOS, MIEMBROS, URL.
- `mirage ws members <ws>`, `ws create <slug> [--name N] [--icon figura:color]`, `ws add <ws> <email> [--role owner|editor|viewer]` (editor por defecto),
  `ws rm <ws> <email>` (busca el `user_id` en `GET /api/workspaces/:ws/members` y hace `DELETE …/members/:id`),
  `ws delete <ws> [-y]` (pide confirmación; sin TTY exige `--yes`).

## UI
- **Barra lateral** (`src/views/html.ts` `sidebar`), de arriba abajo: marca + búsqueda (`#search`); **+ Nuevo sitio** (botón principal; en el dashboard abre el diálogo, fuera navega a `/?workspace=<último>#new`; atajo `n`); **Espacios**: Personal (avatar, nº de sitios de `/api/me`) + cada workspace con su icono, nombre y nº de sitios, menú «⋯» (Miembros, Copiar URL base; admin: Editar workspace, Gestionar en Administración) y, para el admin, *Nuevo workspace* (diálogo global `#ws-dialog`); **Vistas** del espacio actual (Expiran pronto, Con contraseña, Papelera → `/?workspace=<ws>&filter=<vista>`; la papelera solo si puedo borrar ahí; contadores solo en el dashboard); abajo *Conectar* (`/settings/connect`), *Administración* (admin) y *Configuración* (`/settings`), uso, Ko-fi y cuenta. `<aside data-space>`: `~` Personal, `<ws>`, `""` fuera del dashboard (app.js usa el último espacio, `localStorage` `mirage.space`). En el dashboard el filtro solo viene de la URL (no se recuerda). Móvil: la barra superior lleva un «+» para *Nuevo sitio*.
- **Iconos de workspace** (`src/views/wsicons.ts`): `workspaces.icon` = `"<figura>:<color>"` (16 figuras × los 8 colores de avatar; `null` = uno determinista por el slug, FNV-1a, igual en app.js). `POST`/`PATCH /api/workspaces` aceptan `icon` (solo admin; inválido → 400 `err.invalidField`); MCP `create_workspace {icon}`; CLI `ws create --icon rocket:violet`.
- **Configuración** `GET /settings[/<sección>]` (`settingsPage`): Perfil (`/settings`), Preferencias (tema en este navegador, idioma de la cuenta), Seguridad (contraseña), Tokens de API, CLI y MCP (`/settings/connect`); sección desconocida → 404. `GET /tokens` → 301 `/settings/tokens`. El menú de la cuenta enlaza Perfil, Preferencias y Tokens y mantiene el tema rápido.
- **Dashboard por espacio**: `GET /?workspace=<ws>` → `dashboardPage({workspace})`. Datos para app.js: `workspaces`, `workspace` (slug o null) y `role` (`owner|editor|viewer|admin`; `null` si el workspace no existe o no es mío → estado vacío "no existe o no eres miembro"). Personal = `!s.workspace && s.owner_id === user.id`; workspace = `s.workspace.slug === ws`. Encabezado con el nombre, píldora de rol, `/s/<ws>/` y botón *Miembros* (lista de solo lectura, `GET /api/workspaces/:ws`).
- **Por rol** (`level(s)` en `makeSitesList`, por sitio: admin 3; personal propio 3; workspace: viewer 1, editor 2, owner 3): lector → el diálogo de publicar elige otro espacio (selector *Espacio*: Personal + donde soy editor/dueño), sin *Nuevo sitio* en el estado vacío, sin re-subir/extender/ajustes/borrar ni restaurar versiones (sí abrir, copiar, QR, versiones, archivos, descargar); editor → todo eso salvo *Borrar* y la papelera; dueño/admin → todo. El filtro *Papelera* solo aparece con nivel 3 y muestra `x.workspace === ws` (Personal: los personales propios).
- **Publicar en un workspace**: el diálogo muestra el prefijo `/s/<ws>/` y sube con `POST /api/sites/<nombre>/deploy?workspace=<ws>`; re-subir usa la referencia completa (`equipo%2Fdemo`).
- **URLs públicas**: siempre `/s/` + cada segmento de la referencia codificado (`sitePath`): `/s/equipo/demo/`, nunca `/s/equipo%2Fdemo/`. La API sigue usando `encodeURIComponent(ref)`.
- **Ajustes del sitio**: *Dirección* edita el nombre (`s.name`) con el prefijo `/s/<ws>/` y envía `PATCH {slug: nombre}`. Campo *Workspace* (Personal + workspaces donde soy editor/dueño; admin: todos) visible para quien puede mover (dueño del sitio personal, dueño del workspace o admin); cambiarlo pide confirmación (la URL cambia y la anterior redirige) y envía `PATCH {workspace: slug|null}`. El selector *Dueño* (admin) se oculta para sitios de workspace.
- **Admin → pestaña Workspaces** (`#workspaces`): tabla nombre + `/s/<slug>/`, miembros, sitios, uso vs. cuota; *Nuevo workspace* (`#ws-dialog`: nombre y dirección derivada del nombre, editable); menú por fila: *Miembros…* (rol con `<select>` → `PUT /members`, quitar con confirmación → `DELETE /members/:id`, agregar por email con sugerencias de usuarios existentes), *Ver sitios* (filtra *Todos los sitios*), *Renombrar…* (aviso: las URLs viejas redirigen), *Cuota y límites…* (`PATCH {quota_mb, max_sites}`), *Borrar workspace…* (hay que escribir el slug; sus N sitios van a la papelera). En *Sitios*, el filtro de dueño incluye los workspaces (`owner=ws:<slug>`) y la columna *Dueño* muestra el workspace.
- i18n: claves en `src/i18n/{en,es}.workspaces.ts` (`ws.*` para las vistas del servidor, `ui.ws.*` para app.js).

# Invitaciones, restablecer contraseña y correo

## Modelo (`src/db.ts`)
- `invites (id, email NOCASE, role 'admin'|'user', access JSON [{workspace_id, role}], token_hash UNIQUE, invited_by, created_at, expires_at, accepted_at, revoked_at)`; `password_resets (token_hash PK, user_id, created_at, expires_at)`; `settings (key PK, value)` (SMTP).
- Solo se guarda `sha256(token)` (token: 32 bytes base64url). Invitación: 48 h; restablecer: 1 h. Un solo uso: `acceptInvite` reclama la fila (`accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now`) y crea usuario + membresías en una transacción. Un enlace nuevo de restablecer borra los anteriores del usuario. Purga cada hora: enlaces caducados e invitaciones de más de 30 días.

## Correo (`src/mail.ts`)
- Proveedor: `RESEND_API_KEY` (+ `MAIL_FROM`; `RESEND_API_URL` solo para pruebas) → SMTP del panel (nodemailer; `security` = `starttls|tls|none`) → ninguno (solo copiar enlace). La contraseña SMTP va cifrada (AES-256-GCM, clave HKDF de `SECRET`); si no se puede descifrar, `smtpPassUnreadable`.
- `GET /api/mail` → `{mail: {provider, from, resend: {configured, from}, smtp: {host, port, security, user, from, hasPass} | null}}`; `PUT /api/mail` (host vacío = quitar; sin `pass` = conservar; `''` = borrar); `POST /api/mail/test` → al email del admin. Solo admin y solo sesión.

## Invitaciones (solo admin)
- `POST /api/invites {email, admin?, workspaces?: [{workspace, role}], send?}`: `workspace: "*"` = todos los que existen ahora. `send` por defecto = hay proveedor. → 201 `{existing: false, invite, url, mail: {sent, error?} | null}`; si el email ya tiene cuenta → 200 `{existing: true, user, added}` (solo membresías; sin workspaces o con `admin` → 409 `err.userExists`). Reinvitar un email revoca su pendiente. Con token no se puede `admin: true` (403 `err.sessionRequired`).
- `GET /api/invites` → `{invites: [{id, email, role, access: [{workspace, name, role}], status: pending|expired|accepted, invited_by, created_at, expires_at, accepted_at}], mail: {enabled}}` (últimos 30 días, sin revocadas). `POST /api/invites/:id/renew {send?}` → token nuevo + 48 h (el anterior deja de servir). `DELETE /api/invites/:id` → revoca.
- Si el correo falla la invitación se crea igual y el enlace se devuelve (`mail.sent: false, error`).
- Páginas: `GET/POST /invite/:token` (email fijo; nombre + contraseña ×2; al aceptar abre sesión y va a `/?workspace=<primero>`), inválida/caducada/usada → 410 con «pídele una nueva a {quien invitó}».

## Restablecer contraseña
- `GET/POST /forgot` (solo si hay correo; misma respuesta exista o no la cuenta; envío sin esperar; límite 5/15 min por IP y 3/h por email). `GET/POST /reset/:token` (contraseña ×2; cierra todas las sesiones y abre una nueva). `POST /api/users/:id/reset-link {send?}` (admin, solo sesión) → `{url, expires_at, mail}`; cuenta desactivada → 409 `err.userDisabled`.
- Seguridad de las páginas con token: `Cache-Control: no-store`, `Referrer-Policy: same-origin` (no `no-referrer`: el navegador mandaría `Origin: null` y el chequeo CSRF rechazaría el formulario), el token no se escribe en el log (`/invite/abc…`), y `linkByIp` frena tokens al azar (20 fallos / 15 min).

## UI
- Admin → Usuarios: *Invitar personas* (diálogo global `openInvite({email, workspace, role, onDone})`: correo; filas *workspace + rol* con «Todos los workspaces (n)» como opción, que deja una sola fila; *Hacer administrador*; *Enviar por correo* desactivado sin proveedor) → diálogo de resultado con el enlace para copiar. Lista *Invitaciones* (estado, acceso, quién invitó; menú: Copiar enlace nuevo, Reenviar correo, Revocar). El menú de usuario *Restablecer contraseña…* crea el enlace (y lo envía si hay correo). Ya no existe «crear usuario con contraseña» en la UI (`POST /api/users` y `mirage-admin` siguen).
- Admin → Correo (`#correo`): estado del proveedor y formulario SMTP + correo de prueba.
- Atajos: menú «⋯» de un workspace (barra lateral y Admin → Workspaces) *Invitar a este workspace…*; en *Miembros*, «¿No tiene cuenta? Invítalo» y, si el email no existe al agregar, se abre el diálogo de invitar con ese workspace y rol.
- Login: «¿Olvidaste tu contraseña?» solo con correo configurado.

## MCP y CLI
- MCP (remoto y stdio, `FULL_ONLY_TOOLS`): `invite_user {email, workspaces?, send_email?}` (devuelve el enlace), `list_invites`, `revoke_invite {id}`.
- CLI: `mirage invite <email> [--ws WS:ROL ...] [--all-ws ROL] [--no-email] [--json]` (el enlace sale por stdout), `mirage invites [ls] [--json] | renew <id> [--no-email] | revoke <id>`.

# Nota y etiquetas del proyecto

## Datos
- `sites.note` (≤ 1000, recortada; vacía = null), `note_by`, `note_at`. `Site` añade `note`, `note_by: {name, email} | null`, `note_at`, `tags: [{name, color}]` (ordenadas por nombre). Nunca se sirven en `/s/*`.
- `site_tags(site_id, name COLLATE NOCASE)`: el sitio guarda solo el nombre. `tag_colors(scope, name, color)`: color por espacio (`w:<workspace_id>` o `u:<owner_id>` = Personal); sin fila = color determinista por nombre. Paleta: `gray red orange yellow green teal blue purple`. Mover o transferir un sitio no reasigna nada: toma el color del espacio nuevo.
- Etiqueta: 1–32 caracteres, sin comas, `#` inicial y espacios repetidos se quitan; máx. 10 por sitio; sin duplicados (sin distinguir mayúsculas). Si el espacio ya la usa, se conserva cómo se escribe ahí.

## API
- `PATCH /api/sites/:slug` acepta `note` (string|null), `tags` (lista o "a,b": reemplaza; `[]`/null = ninguna), `add_tags`, `remove_tags`. Errores: 400 `err.invalidTag`, `err.tooManyTags`, `err.noteTooLong`. Permiso: editar (editor, dueño, admin). El evento `settings` registra `note`/`tags` solo si cambiaron.
- `POST /api/sites/:slug/deploy?tags=a,b&note=…`: las etiquetas se **agregan** a las que tenga; la nota se reemplaza. Se validan antes de publicar.
- `GET /api/tags?workspace=<ws>|personal` o `?site=<ref>` → `{tags: [{name, color, count}]}` (sitios vivos; ver el espacio basta).
- `PATCH /api/tags {workspace|site, name, color?, new_name?}` → `{tag: {name, color, sites}}`: color o renombrado en todo el espacio; si `new_name` existe, se fusionan. Editor o más (403), 404 `err.tagNotFound`. Un token `publish` no puede (solo GET + deploy).

## UI
- Configuración del sitio: *Nota* (textarea, «Editada por X · hace…») y *Etiquetas* (chips; Enter/coma agregan, Backspace quita la última, autocompletado con las del espacio; clic en una guardada → menú de color). Lo escrito sin Enter se agrega al guardar.
- Lista y tarjetas: hasta 3 chips + «+N» y la nota en una línea. Filtro: sección *Etiquetas* en el menú de filtro (casillas, varias = cualquiera), en la URL `?tags=a,b`.

## MCP y CLI
- MCP (remoto y stdio): `publish_*` aceptan `tags`, `note`; `update_site` acepta `note`, `tags`, `add_tags`, `remove_tags`; `list_sites {tag}`; `list_tags {workspace}`; `update_tag {workspace, name, color?, new_name?}` (`FULL_ONLY_TOOLS`).
- CLI: `mirage publish … --tag a --tag b,c --note "…"`, `mirage list --tag a`, `mirage tag <slug> [a b] [--rm x] [--set "a,b"] [--clear]`, `mirage tags [ls|color <t> <c>|rename <t> <nueva>]` (`-w` elige el espacio; por defecto Personal), `mirage note <slug> ["texto"] [--clear]`.
