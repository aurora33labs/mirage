// Identidad visual de Mirage: logo monocromo y plantilla autocontenida (CSS inline)
// para páginas que se sirven fuera del panel (404, 410, contraseña de sitio).
// Estas páginas viven en /s/* y NUNCA muestran enlaces de apoyo ni nada del panel.
import { APP_NAME } from '../config.ts';
import { esc } from './html.ts';

/** Marca: sol sobre el horizonte y su reflejo. Monocromo (currentColor). */
export function logoSvg(size = 20): string {
  return `<svg class="logo" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M7 12.5a5 5 0 0 1 10 0"/><path d="M3 12.5h18"/><path d="M6.5 16.5h11"/><path d="M9.5 20h5"/></svg>`;
}

/** CSS común de páginas autocontenidas (no dependen de /static). Mismos tokens que el panel. */
const STANDALONE_CSS = `
:root{--bg:#f9fafb;--surface:#fff;--border:#e4e4e8;--border-strong:#d4d4d9;--text:#070709;--muted:#5d5d63;--subtle:#67676d;--accent:#a335ee;--accent-hover:#8f24d9;--accent-ring:rgb(163 53 238 / .35);--danger:#d01a33;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#070709;--surface:#111114;--border:#26262a;--border-strong:#3a3a40;--text:#f9fafb;--muted:#9e9ea3;--subtle:#8b8b91;--accent:#a335ee;--accent-hover:#8f24d9;--accent-ring:rgb(163 53 238 / .5);--danger:#fe3248;color-scheme:dark}}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{min-height:100vh;background:var(--bg);color:var(--text);font:14px/1.5 Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;display:flex;align-items:center;justify-content:center;padding:24px 16px}
.card{width:100%;max-width:380px;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:28px 24px}
.mark{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border:1px solid var(--border);border-radius:8px;color:var(--muted);margin-bottom:16px}
.code{font:500 12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--subtle);margin:0 0 8px}
h1{font-size:17px;line-height:1.3;margin:0 0 6px;font-weight:600;letter-spacing:-.01em}
p{margin:0 0 20px;color:var(--muted);overflow-wrap:anywhere}
strong{color:var(--text);font-weight:600}
.foot{display:flex;align-items:center;gap:6px;margin-top:24px;padding-top:16px;border-top:1px solid var(--border);font-size:12px;color:var(--subtle)}
a.btn,button{display:inline-flex;align-items:center;justify-content:center;font:inherit;font-weight:500;height:34px;padding:0 14px;border-radius:6px;border:1px solid transparent;cursor:pointer;text-decoration:none;color:#fff;background:var(--accent)}
a.btn:hover,button:hover{background:var(--accent-hover)}
a:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
label{display:block;font-size:13px;font-weight:500;margin-bottom:6px}
input{width:100%;height:34px;font:inherit;color:inherit;background:var(--surface);border:1px solid var(--border-strong);border-radius:6px;padding:0 10px;outline:none}
input:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-ring)}
form button{width:100%;margin-top:12px}
.err{color:var(--danger);font-size:13px;margin:0 0 12px}
`;

/** Página HTML completa y autocontenida con identidad sobria de Mirage. */
export function standalonePage(opts: { title: string; body: string; mark?: string; lang?: string }): string {
  return `<!doctype html>
<html lang="${esc(opts.lang ?? 'es')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${esc(opts.title)}</title>
<link rel="icon" href="${FAVICON}">
<style>${STANDALONE_CSS}</style>
</head>
<body>
<main class="card">
<div class="mark">${opts.mark ?? logoSvg(18)}</div>
${opts.body}
<div class="foot">${logoSvg(14)}<span>${esc(APP_NAME)}</span></div>
</main>
</body>
</html>`;
}

export const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%237c3aed'/%3E%3Cg fill='none' stroke='%23fff' stroke-width='2.4' stroke-linecap='round'%3E%3Cpath d='M10 16.5a6 6 0 0 1 12 0'/%3E%3Cpath d='M6 16.5h20'/%3E%3Cpath d='M9.5 21h13'/%3E%3Cpath d='M13 25h6'/%3E%3C/g%3E%3C/svg%3E";
