# Referencia de Mirage

Todo lo que el [README](../README.es.md) deja fuera: lista completa de funciones, configuración, línea de comandos, API, MCP, copias y seguridad. [English](reference.md)

## Funciones

- **Arrastra y suelta cualquier cosa estática**: carpetas (con subcarpetas y assets), `.zip`, `.html` sueltos o Markdown.
- **Markdown renderizado**: los `.md` se sirven como HTML limpio (tema claro/oscuro, índice, resaltado de código). Una carpeta
  sin `index.html` usa `index.md` o `README.md` como portada. Añade `?raw` para ver el original.
- **Links que expiran**: nunca, 1 hora, 1 día, 7 días o 30 días. Un enlace caducado responde `410 Gone` y se limpia solo.
- **Versiones y rollback**: al re-publicar se guardan las versiones anteriores (5 por defecto) y puedes restaurar cualquiera.
- **Contraseña** por sitio.
- **Notas y etiquetas**: una nota interna por sitio (quién la editó y cuándo) y etiquetas libres con color por espacio; filtra la lista por etiqueta. También desde la API, la CLI y el MCP. Nunca se muestran en la página publicada.
- **Sandbox por defecto**: los sitios se sirven con `CSP: sandbox` (origen opaco), así el JavaScript subido no puede tocar el panel.
- **Contador de vistas**: solo navegaciones HTML, sin cookies y sin guardar IPs.
- **Multiusuario**: admin y usuarios normales; cada uno gestiona sus sitios y tokens.
- **Invitaciones**: invita por correo a uno o varios workspaces con su rol; la persona recibe un enlace de un solo uso (48 h) para poner su nombre y contraseña. Correo con Resend o SMTP, o simplemente copia el enlace. «¿Olvidaste tu contraseña?» funciona igual.
- **Estadísticas**: mapa de actividad tipo GitHub (sitios nuevos, publicaciones, cambios de configuración, vistas), gráfica por día, almacenamiento usado y disponible (por espacio, y el disco del servidor para el admin), sitios más activos y actividad reciente; de todo lo que ves, de un workspace o de un solo sitio. Las vistas se cuentan por hora sin guardar nada de los visitantes.
- **Español e inglés**: panel, errores de la API, MCP y CLI; se detecta del navegador o la terminal y cada usuario puede fijar el suyo.
- **CLI**: comando `mirage` de un solo archivo y sin dependencias (Node ≥ 20), servido por tu propia instancia.
- **MCP local y remoto**: deja que Claude (Claude Code, claude.ai, móvil) u otro cliente MCP publique por ti.
- **API JSON** sencilla con tokens Bearer.
- **Ligero**: Node 24 + Hono + SQLite integrado; un contenedor, un volumen, sin paso de build.

## Desplegar en Railway

1. En Railway, crea un proyecto desde este repositorio de GitHub. Construye el `Dockerfile` y lee `railway.json`.
2. Agrega un volumen montado en `/data`. Sin él, cada despliegue borra tus sitios.
3. Define `ADMIN_EMAIL`, `ADMIN_PASSWORD` (larga y única) y `TRUST_PROXY=1`.
4. Genera un dominio público. `PUBLIC_URL` lo usa solo; defínela tú únicamente si usas un dominio propio.

## Configuración

| Variable | Por defecto | Descripción |
|---|---|---|
| `PUBLIC_URL` | `https://$RAILWAY_PUBLIC_DOMAIN`, si no `http://localhost:$PORT` | URL pública de la instancia (enlaces, CLI servida, verificación de Origin). |
| `ADMIN_EMAIL` | `admin@localhost` | Email del primer admin; solo se crea en el primer arranque. |
| `ADMIN_PASSWORD` | aleatoria, se imprime una vez | Contraseña del primer admin. |
| `SECRET` | generado en `$DATA_DIR/secret` | Secreto HMAC para las cookies de sitios con contraseña; también cifra la contraseña SMTP guardada en el panel. |
| `APP_NAME` | `Mirage` | Nombre de la instancia en el panel. |
| `SUPPORT_URL` | `https://ko-fi.com/aurora33` | Enlace de apoyo en el panel (nunca en los sitios publicados). |
| `SHOW_SUPPORT` | `true` | `false` para ocultarlo. |
| `MAX_UPLOAD_MB` | `100` | Tamaño máximo por publicación. |
| `MAX_VERSIONS` | `5` | Versiones anteriores que se guardan por sitio (0–50). |
| `DEFAULT_EXPIRY` | `never` | Caducidad por defecto de sitios nuevos: `never`, `1h`, `1d`, `7d`, `30d`. |
| `TRASH_DAYS` | `7` | Días que un sitio borrado o caducado pasa en la papelera antes de purgarse (0 = borrar al instante). |
| `DEFAULT_QUOTA_MB` | _(sin límite)_ | Espacio por usuario en MB, contando versiones. El admin puede cambiarlo por usuario. |
| `STORAGE_LIMIT_MB` | _(sin límite)_ | Lo máximo que ocupa Mirage en el servidor (todos los sitios, versiones y la papelera). Al llegar solo se rechazan publicaciones nuevas. Administración → Almacenamiento lo cambia. |
| `DISK_RESERVE_MB` | `1024` | Disco libre mínimo; por debajo se pausan las publicaciones. Administración → Almacenamiento lo cambia. |
| `DEFAULT_MAX_SITES` | _(sin límite)_ | Máximo de sitios activos por usuario. El admin puede cambiarlo por usuario. |
| `RESEND_API_KEY` | _(vacío)_ | Envía los correos (invitaciones, restablecer contraseña) con la API de [Resend](https://resend.com). Tiene prioridad sobre el SMTP de *Administración → Correo*. |
| `MAIL_FROM` | _(vacío)_ | Remitente con Resend, p. ej. `Mirage <no-reply@example.com>` (su dominio debe estar verificado en Resend). |
| `TRUST_PROXY` | _(apagado)_ | Ponlo en `1` detrás de un proxy inverso para que el límite de intentos de login use la IP real (`X-Forwarded-For`). |
| `DEFAULT_LOCALE` | `es` | Idioma por defecto del panel, los errores de la API y el MCP: `es` o `en`. Se usa cuando ni la preferencia del usuario ni el `Accept-Language` del navegador coinciden. |
| `PORT` | `3000` | Puerto HTTP. |
| `DATA_DIR` | `/data` | Base SQLite, sitios y versiones. Monta un volumen aquí y respáldalo. |

Ver [`.env.example`](../.env.example).

## CLI

Cada instancia sirve su propia CLI, ya configurada para apuntar a sí misma:

```sh
curl -fsSL https://mirage.example.com/install.sh | sh   # instala ~/.local/bin/mirage (Node ≥ 20)
mirage login                                           # pega un token creado en /settings/tokens
mirage publish ./dist --slug demo --expires 7d         # carpeta, .zip, .html, .md u otro archivo
mirage publish notas.md --title "Notas de la junta" --password s3creto
mirage list                                            # con caducidad, vistas y versiones
mirage versions demo && mirage rollback demo 2
mirage files demo | mirage open demo | mirage rm demo
mirage ws                                              # tus workspaces (espacios compartidos), rol y sitios
mirage -w equipo publish ./dist --slug demo            # → /s/equipo/demo/ (o --slug equipo/demo)
mirage list -w equipo                                  # solo ese workspace; -w '~' = solo sitios personales
mirage ws create equipo --name "Equipo" --icon rocket:violet && mirage ws add equipo ana@example.com --role editor   # admin
mirage invite ana@example.com --ws equipo:editor --ws docs:viewer   # admin: enlace de un solo uso (48 h), por correo si está configurado
mirage invites && mirage invites revoke 3
mirage stats --ws equipo --days 90                     # almacenamiento, actividad, sitios más activos (también: --site SLUG, --json)
mirage publish ./dist --tag cliente-x --tag propuesta --note "v2 para revisión"
mirage tag demo urgente --rm borrador && mirage list --tag urgente   # etiquetas (también: --set "a,b", --clear)
mirage tags -w equipo && mirage tags color urgente red   # etiquetas de un espacio; color o renombrar
mirage note demo "Esperando el OK del cliente"          # nota interna (--clear la borra)
```

`MIRAGE_URL` y `MIRAGE_TOKEN` tienen prioridad sobre la configuración guardada (`~/.config/mirage/config.json`); `MIRAGE_WORKSPACE` fija un `-w` por defecto.
La CLI habla español o inglés: `MIRAGE_LANG=es|en`; si no está definida, sigue `LC_ALL` / `LC_MESSAGES` / `LANG`
(español si empieza con `es`, inglés en otro caso). Envía `Accept-Language`, así los errores del servidor llegan en el mismo idioma.

### API

```sh
curl -H "Authorization: Bearer $MIRAGE_TOKEN" -H 'Content-Type: text/html' \
  --data-binary @pagina.html "https://mirage.example.com/api/sites/mi-pagina/deploy?expires=1d&tags=reporte,q3"
```

El cuerpo puede ser `application/zip`, `text/html` o `text/markdown`. Otros endpoints: `GET /api/sites`,
`PATCH|DELETE /api/sites/:slug` (también `note`, `tags`, `add_tags`, `remove_tags`), `GET|PATCH /api/tags`, `GET /api/sites/:slug/files`, `GET /api/sites/:slug/versions`,
`POST /api/sites/:slug/rollback/:n`. Referencia completa: [`docs/CONTRACT.md`](CONTRACT.md).

## MCP (que tu IA publique)

| Cliente | Configuración | Puede publicar |
|---|---|---|
| Claude Code (local) | `claude mcp add -s user mirage -- mirage mcp` | carpetas y archivos locales (`publish_path`), HTML y Markdown |
| claude.ai / Claude móvil | Configuración → Conectores → conector personalizado con URL `https://mirage.example.com/mcp/<token>` | HTML, Markdown y archivos inline |
| Otros clientes MCP HTTP | `POST https://mirage.example.com/mcp` con `Authorization: Bearer <token>` | igual que claude.ai |

Herramientas: `publish_html`, `publish_markdown`, `publish_files` (remoto) / `publish_path` (local), `list_sites`, `list_files`,
`update_site`, `delete_site`, `list_versions`, `rollback_site`, `list_tags`, `update_tag`, `get_stats`, `list_workspaces` (+ admin: `create_workspace`,
`set_workspace_member`, `remove_workspace_member`, `delete_workspace`). Las de publicación aceptan `expires` y todas las
de sitios aceptan `workspace` para trabajar en `/s/<workspace>/<slug>/`. Publicar y `update_site` aceptan `tags` y `note`;
`list_sites` filtra por `tag`.

Y luego basta con pedir: *"Publica este informe en Mirage por 7 días y dame el link."* o *"Publícalo en el workspace del equipo."* o *"Etiqueta como aprobado todo lo del cliente X."*

## Recuperación, copias y actualizaciones

`mirage-admin` se ejecuta junto a los datos (funciona con el servidor en marcha):

```sh
docker exec mirage mirage-admin reset-password tu@example.com     # muestra una contraseña nueva una vez y cierra sus sesiones
docker exec mirage mirage-admin create-admin rescate@example.com  # otro admin (contraseña generada si no se indica)
docker exec mirage mirage-admin enable alguien@example.com        # reactiva una cuenta desactivada
docker exec mirage mirage-admin list-users
docker exec mirage mirage-admin backup /data/backups/mirage-$(date +%F).tgz
```

Desde el código: `DATA_DIR=./data node src/admin.ts help`. Los mensajes siguen `MIRAGE_LANG` / `LANG` (es/en).

- **Copia**: `mirage-admin backup <archivo.tgz>` hace una instantánea consistente de la base de datos (`VACUUM INTO`) y la
  empaqueta con `sites/`, `versions/` y `secret`. Guarda el archivo fuera del servidor.
- **Restaurar**: detén el contenedor, extrae la copia en el directorio de datos (reemplaza `db.sqlite`, `sites/`,
  `versions/`, `secret`; borra `db.sqlite-wal` / `db.sqlite-shm` si quedaran) y arráncalo:
  `docker stop mirage && tar xzf copia.tgz -C /ruta/a/data && rm -f /ruta/a/data/db.sqlite-{wal,shm} && docker start mirage`.
- **Actualizar**: primero una copia; luego reconstruye la imagen con el código nuevo (o vuelve a desplegar) y recrea el contenedor. Las
  migraciones son aditivas y corren al arrancar. `deploy/vps/deploy.sh` hace una copia automáticamente antes de reemplazar el contenedor.
- `docker stop` apaga de forma ordenada: las subidas en curso tienen hasta 10 s para terminar.

## Seguridad

- **Sandbox**: los sitios se sirven con `Content-Security-Policy: sandbox …` (sin `allow-same-origin`): corren en un origen
  opaco, sin acceso a la sesión del panel, cookies ni localStorage. Solo un admin puede desactivarlo por sitio.
- **Mismo origen**: el panel y los sitios comparten dominio, por eso el sandbox es clave; el iframe de vista previa del panel
  también va con sandbox. Las peticiones del panel se protegen verificando `Origin` (CSRF).
- **Contraseñas**: protección por sitio (hash scrypt, cookies firmadas). Las contraseñas de usuario usan scrypt.
- **Tokens**: se guardan hasheados. La URL `/mcp/<token>` contiene el token: trátala como una contraseña.
  Crea el token del conector como **Solo publicar** (publica y reemplaza tus sitios, pero no puede borrarlos ni cambiar sus
  ajustes) y con caducidad (30 días, 90 días, 1 año). Un token no puede gestionar tokens, usuarios ni contraseñas.
- **Cuentas**: un admin puede desactivar a un usuario (no entra, sus tokens dejan de valer, sus sitios siguen en línea).
- Las rutas absolutas dentro de un sitio (`/css/app.css`) se redirigen al sitio correcto usando el `Referer`.

¿Encontraste una vulnerabilidad? Lee [SECURITY.md](../SECURITY.md).
