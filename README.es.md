![Mirage: publica una página en segundos](docs/img/cover.es.png)

<p align="center"><a href="README.md">English</a> · <b>Español</b></p>

<p align="center"><a href="https://ko-fi.com/aurora33"><img src="https://ko-fi.com/img/githubbutton_sm.svg" alt="Apóyanos en Ko-fi" height="36"></a></p>

# Mirage

Tu propio servidor para publicar páginas web en segundos. Suelta una carpeta, un `.zip`, un archivo HTML o Markdown, o pídeselo a tu IA, y comparte el enlace.

![Cómo funciona: envías una carpeta, Mirage la publica y compartes el enlace](docs/img/how-it-works.es.png)

## Instálalo con un prompt

Pega esto en un agente de IA que pueda ejecutar comandos en tu computadora (Claude Code, Codex, Gemini CLI…):

```text
Instala Mirage en mi computadora desde GitHub siguiendo paso a paso https://github.com/aurora33labs/mirage/blob/main/INSTALL.md. Antes de ejecutar cada comando, explícame qué hará y pídeme confirmación. Al terminar, abre el panel y ayúdame a conectarlo con mi IA. Háblame en español.
```

## Instálalo a mano

Necesitas [Docker](https://docs.docker.com/get-docker/) y Git. Cambia el correo por el tuyo:

```bash
git clone https://github.com/aurora33labs/mirage && cd mirage
docker build -t mirage .
docker run -d --name mirage --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v mirage-data:/data \
  -e ADMIN_EMAIL=tu@example.com mirage
docker logs mirage
```

El último comando muestra tu primera contraseña. Abre <http://localhost:3000>, entra y cámbiala.

En tu computadora, solo tú puedes abrir los enlaces. Para compartirlos, pon Mirage en internet con [Railway](docs/reference.es.md#desplegar-en-railway) o en [tu propio servidor](deploy/vps/README.md).

## Lo que incluye

![Funciones: enlaces que caducan, versiones, contraseñas, equipos, notas y etiquetas, y estadísticas](docs/img/features.es.png)

<p align="center"><img src="docs/screenshot.png" alt="Panel de Mirage: páginas con etiquetas, notas, caducidad y contraseña" width="900"></p>

El panel, la línea de comandos y el servidor MCP hablan español e inglés.

## Conecta tu IA

Crea un token en **Ajustes → Tokens** y luego:

```bash
curl -fsSL http://localhost:3000/install.sh | sh
mirage login --url http://localhost:3000
claude mcp add -s user mirage -- mirage mcp
```

Después pide: *«Publica este reporte en Mirage por 7 días y dame el enlace»*. Para claude.ai y otros agentes, mira [MCP](docs/reference.es.md#mcp-que-tu-ia-publique).

## Tareas comunes

| Quiero… | Haz esto |
|---|---|
| Publicar desde la terminal | `mirage publish ./carpeta --slug demo --expires 7d` |
| Volver a una versión anterior | `mirage versions demo` · `mirage rollback demo 2` |
| Apagarlo o encenderlo | `docker stop mirage` · `docker start mirage` |
| Restablecer mi contraseña | `docker exec mirage mirage-admin reset-password tu@example.com` |
| Respaldarlo o actualizarlo | [INSTALL.md](INSTALL.md#update) (en inglés) |

## Documentación

- [INSTALL.md](INSTALL.md): instalación paso a paso para un agente de IA (en inglés)
- [Referencia](docs/reference.es.md): todas las funciones, configuración, línea de comandos, API, MCP, copias y seguridad
- [Tu propio servidor](deploy/vps/README.md): despliegue por SSH
- [Contrato de la API](docs/CONTRACT.md): todo el detalle técnico
- [Contribuir](CONTRIBUTING.md) · [Seguridad](SECURITY.md)

## Apoya el proyecto

Mirage es gratis. Si te sirve, [invítanos un café en Ko-fi](https://ko-fi.com/aurora33).

## Licencia

[GNU AGPL-3.0](LICENSE) © [Aurora33](https://github.com/aurora33labs). Puedes usar, estudiar, modificar y compartir Mirage gratis, también con fines comerciales. Si distribuyes una versión modificada **o la ofreces a otros a través de una red**, debes compartir su código fuente completo bajo la misma licencia.
