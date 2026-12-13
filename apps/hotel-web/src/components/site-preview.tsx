'use client';

import type { SitePackage } from '@hotel/hub-protocol';
import { renderSite, type RenderedSite } from '@hotel/site-themes';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { siteMessage } from '@/lib/site-messages';

/**
 * The page of /sajt/pregled: the package the hub would get now (saved, not
 * published), rendered by the same theme code the hub uses. `lang` and `path`
 * come from the query, which the theme's own links write (`?lang=&path=`).
 */
export function SitePreview() {
  const [site, setSite] = useState<RenderedSite | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const lang = q.get('lang') || 'sr';
    const path = q.get('path') ?? '';
    api<SitePackage>(`/site/preview-package?lang=${encodeURIComponent(lang)}`)
      .then((pkg) =>
        setSite(
          renderSite(pkg, {
            lang,
            path,
            mediaBase: '/api/media',
            bookingUrl: '#',
            siteUrl: `${window.location.origin}/sajt/pregled`,
            preview: true,
          }),
        ),
      )
      .catch((err) => setError(siteMessage(err)));
  }, []);

  if (error) return <p role="alert">{error}</p>;
  if (site === undefined) return <p>Učitavanje pregleda…</p>;
  if (site === null) return <p role="alert">Ova stranica ili jezik ne postoje na sajtu.</p>;
  return site.body;
}
