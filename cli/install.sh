#!/bin/sh
# Instalador de mirage (CLI + servidor MCP de Mirage)
#   curl -fsSL https://<tu-instancia>/install.sh | sh   (cada instancia lo sirve apuntando a sí misma)
set -eu

BASE_URL="${MIRAGE_URL:-http://localhost:3000}"
BASE_URL="${BASE_URL%/}"
DEST_DIR="${MIRAGE_DIR:-$HOME/.local/bin}"
DEST="$DEST_DIR/mirage"
SRC="$BASE_URL/mirage"

# Idioma de los mensajes: MIRAGE_LANG > LC_ALL > LC_MESSAGES > LANG ("es*" → español; si no, inglés)
case "${MIRAGE_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}" in
  es*|ES*) UI_LANG=es ;;
  *) UI_LANG=en ;;
esac
# m "texto en español" "English text"
m() { if [ "$UI_LANG" = es ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }

say() { printf '%s\n' "$*"; }
warn() { printf '%s: %s\n' "$(m Aviso Warning)" "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

mkdir -p "$DEST_DIR" || die "$(m "no se pudo crear $DEST_DIR" "could not create $DEST_DIR")"
TMP="$DEST.tmp.$$"
trap 'rm -f "$TMP"' EXIT INT TERM

say "$(m "Descargando $SRC ..." "Downloading $SRC ...")"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$SRC" -o "$TMP" || die "$(m "falló la descarga con curl" "download with curl failed")"
elif command -v wget >/dev/null 2>&1; then
  wget -q -O "$TMP" "$SRC" || die "$(m "falló la descarga con wget" "download with wget failed")"
else
  die "$(m "se necesita curl o wget" "curl or wget is required")"
fi

head -n 1 "$TMP" | grep -q '^#!.*node' || die "$(m "el archivo descargado no parece ser mirage (¿URL correcta? $SRC)" "the downloaded file does not look like mirage (wrong URL? $SRC)")"
chmod +x "$TMP"
mv -f "$TMP" "$DEST"
trap - EXIT INT TERM
say "$(m "Instalado en $DEST" "Installed to $DEST")"

# Node >= 20
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  if [ "${NODE_MAJOR:-0}" -lt 20 ] 2>/dev/null; then
    warn "$(m "mirage requiere Node >= 20 (tienes $(node --version)). Actualiza Node: https://nodejs.org" "mirage requires Node >= 20 (you have $(node --version)). Update Node: https://nodejs.org")"
  fi
else
  warn "$(m "no se encontró 'node'. mirage requiere Node >= 20: https://nodejs.org" "'node' not found. mirage requires Node >= 20: https://nodejs.org")"
fi

# PATH
case ":${PATH}:" in
  *":$DEST_DIR:"*) IN_PATH=1 ;;
  *) IN_PATH=0 ;;
esac
if [ "$IN_PATH" -eq 0 ]; then
  warn "$(m "$DEST_DIR no está en tu PATH. Añádelo:" "$DEST_DIR is not in your PATH. Add it:")"
  say "  bash:  echo 'export PATH=\"$DEST_DIR:\$PATH\"' >> ~/.bashrc"
  say "  zsh:   echo 'export PATH=\"$DEST_DIR:\$PATH\"' >> ~/.zshrc"
  say "  fish:  fish_add_path $DEST_DIR"
  BIN="$DEST"
else
  BIN="mirage"
fi

say ""
say "$(m "Siguientes pasos:" "Next steps:")"
say "$(m "  1. $BIN login                 # pega un token creado en $BASE_URL/tokens" "  1. $BIN login                 # paste a token created at $BASE_URL/tokens")"
say "$(m "  2. $BIN publish ./carpeta     # publica una carpeta, .zip, .html o .md" "  2. $BIN publish ./folder      # publish a folder, .zip, .html or .md")"
say "$(m "  3. claude mcp add -s user mirage -- $DEST mcp   # integra con Claude Code" "  3. claude mcp add -s user mirage -- $DEST mcp   # integrate with Claude Code")"
