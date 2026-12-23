import { APP_NAME } from '../config.ts';
import { esc } from './html.ts';
import { standalonePage } from './brand.ts';
import { icon } from './icons.ts';
import { t } from '../i18n/index.ts';
import type { Locale } from '../i18n/index.ts';

/** 410: el sitio expiró o fue retirado. Autocontenida (CSS inline). */
export function gonePage(locale: Locale): string {
  return standalonePage({
    lang: locale,
    title: `${t(locale, 'public.gone.title')} · ${APP_NAME}`,
    mark: icon('clock', 18),
    body: `<p class="code">410</p>
<h1>${esc(t(locale, 'public.gone.heading'))}</h1>
<p>${esc(t(locale, 'public.gone.body'))}</p>`,
  });
}
