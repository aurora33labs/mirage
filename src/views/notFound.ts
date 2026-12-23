import { APP_NAME } from '../config.ts';
import { esc } from './html.ts';
import { standalonePage } from './brand.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';

/** 404 autocontenida (se sirve también bajo /s/*, sin depender de /static). */
export function notFoundPage(locale: Locale): string {
  return standalonePage({
    lang: locale,
    title: `${t(locale, 'public.notFound.title')} · ${APP_NAME}`,
    body: `<p class="code">404</p>
<h1>${esc(t(locale, 'public.notFound.heading'))}</h1>
<p>${esc(t(locale, 'public.notFound.body'))}</p>
<a class="btn" href="/">${esc(t(locale, 'public.notFound.home'))}</a>`,
  });
}
