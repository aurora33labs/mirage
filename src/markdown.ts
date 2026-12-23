// Render de Markdown en el servidor → documento HTML autocontenido (CSS inline, claro/oscuro, TOC, highlight).
// Los sitios se sirven con CSP sandbox, así que no se sanitiza más allá de lo que se hace con el HTML subido.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Marked } from 'marked';
import type { Tokens } from 'marked';
import hljs from 'highlight.js/lib/common';

const require = createRequire(import.meta.url);
const hlCss = (name: string): string => {
  try {
    return readFileSync(require.resolve(`highlight.js/styles/${name}.min.css`), 'utf8');
  } catch {
    return '';
  }
};
const HL_LIGHT = hlCss('github');
const HL_DARK = hlCss('github-dark');

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function slugifyHeading(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 80) || 'seccion'
  );
}

/** Título de un markdown: primer heading `# ` (fuera de bloques de código). */
export function extractMarkdownTitle(src: string): string | undefined {
  let fence = false;
  for (const line of src.slice(0, 65536).split(/\r?\n/)) {
    if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^\s{0,3}#\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      const t = m[1]
        .replace(/[*_`]/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .trim();
      if (t) return t.slice(0, 200);
    }
  }
  return undefined;
}

type Heading = { depth: number; text: string; id: string };

const CSS = `
:root{color-scheme:light dark;--bg:#ffffff;--fg:#1f2328;--muted:#59636e;--border:#d1d9e0;--soft:#f6f8fa;--link:#0969da;--code-bg:#f6f8fa;--inline-bg:rgba(129,139,152,.15);--quote:#59636e;--mark:#fff8c5}
@media (prefers-color-scheme: dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#9198a1;--border:#3d444d;--soft:#151b23;--link:#4493f8;--code-bg:#151b23;--inline-bg:rgba(101,108,118,.2);--quote:#9198a1;--mark:#bb800926}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;word-wrap:break-word}
.wrap{max-width:820px;margin:0 auto;padding:32px 20px 64px}
.topbar{display:flex;justify-content:flex-end;font-size:12px;margin-bottom:8px}
.topbar a{color:var(--muted);text-decoration:none;border:1px solid var(--border);border-radius:6px;padding:2px 8px}
.topbar a:hover{color:var(--link);border-color:var(--link)}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
h1,h2,h3,h4,h5,h6{margin:1.5em 0 .6em;font-weight:600;line-height:1.25;scroll-margin-top:16px}
h1{font-size:2em;padding-bottom:.3em;border-bottom:1px solid var(--border)}
h2{font-size:1.5em;padding-bottom:.3em;border-bottom:1px solid var(--border)}
h3{font-size:1.25em}h4{font-size:1em}h5{font-size:.875em}h6{font-size:.85em;color:var(--muted)}
.content>:first-child{margin-top:0}
p,ul,ol,dl,table,pre,blockquote,details{margin:0 0 1em}
ul,ol{padding-left:2em}li+li{margin-top:.25em}li>ul,li>ol{margin:.25em 0 0}
blockquote{padding:0 1em;color:var(--quote);border-left:.25em solid var(--border)}
hr{height:.25em;padding:0;margin:1.5em 0;background:var(--border);border:0}
img,video{max-width:100%;height:auto;border-radius:4px}
code,kbd,pre,samp{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;font-size:85%}
:not(pre)>code{padding:.2em .4em;background:var(--inline-bg);border-radius:6px;white-space:break-spaces}
pre{padding:16px;overflow:auto;line-height:1.45;background:var(--code-bg);border-radius:6px;border:1px solid var(--border)}
pre code{font-size:100%;padding:0;background:transparent;white-space:pre}
pre code.hljs{padding:0;background:transparent}
kbd{padding:2px 5px;border:1px solid var(--border);border-bottom-width:2px;border-radius:6px;background:var(--soft)}
table{display:block;width:max-content;max-width:100%;overflow:auto;border-collapse:collapse;border-spacing:0}
th,td{padding:6px 13px;border:1px solid var(--border)}th{font-weight:600;background:var(--soft)}
tr:nth-child(2n) td{background:var(--soft)}
mark{background:var(--mark);color:inherit}
input[type=checkbox]{margin:0 .3em 0 -1.3em;vertical-align:middle}
li:has(>input[type=checkbox]){list-style:none}
.toc{margin:0 0 2em;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--soft);font-size:14px}
.toc strong{display:block;margin-bottom:4px;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
.toc ul{margin:0;padding-left:1.2em}.toc li+li{margin-top:2px}.toc .d3{margin-left:1.2em}
@media (max-width:600px){.wrap{padding:20px 16px 48px}h1{font-size:1.7em}h2{font-size:1.35em}}
@media print{.topbar,.toc{display:none}.wrap{max-width:none;padding:0}}
`;

function hlTheme(): string {
  // El tema claro aplica siempre; el oscuro lo sobrescribe dentro de la media query.
  // Va antes del CSS propio para que éste gane (padding/fondo de pre code.hljs).
  return `${HL_LIGHT}\n@media (prefers-color-scheme: dark){${HL_DARK}}`;
}

export type MarkdownOptions = { title?: string; rawHref?: string; filename?: string };

/** Convierte markdown en un documento HTML completo y autocontenido. */
export function renderMarkdown(src: string, opts: MarkdownOptions = {}): string {
  src = src.replace(/^﻿/, '');
  const headings: Heading[] = [];
  const used = new Map<string, number>();
  let firstH1: string | undefined;

  const md = new Marked({ gfm: true, breaks: false });
  md.use({
    renderer: {
      heading(this: { parser: { parseInline(t: Tokens.Heading['tokens']): string } }, t: Tokens.Heading) {
        const inner = this.parser.parseInline(t.tokens);
        const plain = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim();
        let id = slugifyHeading(plain);
        const seen = used.get(id) ?? 0;
        used.set(id, seen + 1);
        if (seen) id = `${id}-${seen}`;
        if (t.depth === 1 && firstH1 === undefined) firstH1 = plain;
        if (t.depth === 2 || t.depth === 3) headings.push({ depth: t.depth, text: plain, id });
        return `<h${t.depth} id="${esc(id)}">${inner}</h${t.depth}>\n`;
      },
      code(t: Tokens.Code) {
        const lang = (t.lang || '').trim().split(/\s+/)[0].toLowerCase();
        let body: string;
        let cls = 'hljs';
        try {
          if (lang && hljs.getLanguage(lang)) {
            body = hljs.highlight(t.text, { language: lang, ignoreIllegals: true }).value;
            cls += ` language-${lang}`;
          } else if (!lang && t.text.length < 20000) {
            const r = hljs.highlightAuto(t.text);
            body = r.relevance >= 5 ? r.value : esc(t.text);
          } else {
            body = esc(t.text);
            if (lang) cls += ` language-${esc(lang)}`;
          }
        } catch {
          body = esc(t.text);
        }
        return `<pre><code class="${cls}">${body}\n</code></pre>\n`;
      },
    },
  });

  const content = md.parse(src, { async: false }) as string;
  const title = firstH1 || opts.title || opts.filename || 'Documento';

  let toc = '';
  if (headings.length >= 3) {
    toc =
      `<nav class="toc" aria-label="Contenido"><strong>Contenido</strong><ul>` +
      headings.map((h) => `<li class="d${h.depth}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('') +
      `</ul></nav>`;
  }
  const raw = opts.rawHref
    ? `<div class="topbar"><a href="${esc(opts.rawHref)}" title="Ver el markdown original">ver original</a></div>`
    : '';

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${esc(title)}</title>
<style>${hlTheme()}
${CSS}</style></head>
<body><main class="wrap">${raw}${toc}<article class="content">
${content}</article></main></body></html>`;
}
