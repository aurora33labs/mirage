import { APP_NAME } from '../config.ts';
import { esc } from './html.ts';
import { standalonePage } from './brand.ts';
import { icon } from './icons.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';

/** Página autónoma (CSS inline) para sitios protegidos con contraseña. Sin nada del panel. */
export function sitePasswordPage(opts: { slug: string; title: string; error?: boolean | 'tooMany'; locale: Locale }): string {
  const name = opts.title || opts.slug;
  const l = opts.locale;
  // El nombre va escapado antes de insertarlo en la frase traducida (que no contiene HTML).
  const intro = esc(t(l, 'public.password.intro', { name: '\u0000' })).replace('\u0000', `<strong>${esc(name)}</strong>`);
  return standalonePage({
    lang: l,
    title: `${t(l, 'public.password.title')} · ${name} · ${APP_NAME}`,
    mark: icon('lock', 18),
    body: `<h1>${esc(t(l, 'public.password.heading'))}</h1>
<p>${intro}</p>
${opts.error ? `<p class="err" role="alert">${esc(t(l, opts.error === 'tooMany' ? 'public.password.tooMany' : 'public.password.wrong'))}</p>` : ''}
<form method="post" action="/s/${esc(opts.slug.split('/').map(encodeURIComponent).join('/'))}/__auth">
  <label for="pw">${esc(t(l, 'public.password.label'))}</label>
  <input id="pw" type="password" name="password" autocomplete="current-password" required autofocus>
  <button type="submit">${esc(t(l, 'public.password.submit'))}</button>
</form>`,
  });
}
