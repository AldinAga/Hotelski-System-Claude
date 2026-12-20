import { BackToTop } from '@hotel/site-themes';
import { headers } from 'next/headers';
import { LANG_HEADER, pageLang } from '@/lib/lang';

// Every 404 of the public hub pages (an unknown site, page or language). Next's
// default 404 has no Back to top button; every public page must have one.
const TEXT: Record<string, { title: string; body: string }> = {
  sr: { title: 'Stranica nije pronađena.', body: 'Adresa ne postoji ili je stranica uklonjena.' },
  en: { title: 'Page not found.', body: 'This address does not exist or the page was removed.' },
};

export default async function NotFound() {
  const lang = pageLang((await headers()).get(LANG_HEADER));
  const t = TEXT[lang] ?? TEXT.en;
  return (
    <main style={{ maxWidth: 640, margin: '0 auto', padding: '18vh 24px 64px', fontFamily: 'system-ui, sans-serif', lineHeight: 1.6 }}>
      <h1>{t.title}</h1>
      <p>{t.body}</p>
      <BackToTop lang={lang} />
    </main>
  );
}
