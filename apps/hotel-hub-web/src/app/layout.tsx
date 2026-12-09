import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { htmlLang, LANG_HEADER, pageLang } from '@/lib/lang';

// The one root layout of every public hub page (only Task 1 changes it). The
// language comes from `?lang=` through src/middleware.ts. Booking, payment and
// the portal are never indexed; a hotel site page overrides `robots` in its own
// metadata (Next merges metadata, the page wins).
export const metadata: Metadata = {
  title: 'Hotel',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light dark',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const lang = pageLang((await headers()).get(LANG_HEADER));
  return (
    <html lang={htmlLang(lang)}>
      <body>{children}</body>
    </html>
  );
}
