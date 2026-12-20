'use client';

import { useState } from 'react';

export const DEVICES = [
  { name: 'Računar', width: 1280 },
  { name: 'Tablet', width: 820 },
  { name: 'Telefon', width: 390 },
] as const;

/**
 * The site as it would be published, in an iframe of /sajt/pregled at one of
 * three widths. The width is the iframe's own, never a query parameter: links
 * inside the theme replace the whole query (`?lang=&path=`). `revision` changes
 * after every save, which loads the preview again.
 */
export function DevicePreview({ lang, path, revision }: { lang: string; path: string; revision: number }) {
  const [width, setWidth] = useState<number>(DEVICES[0].width);
  const src = `/sajt/pregled?lang=${encodeURIComponent(lang)}&path=${encodeURIComponent(path)}`;
  return (
    <section aria-label="Pregled" className="stack">
      <div className="row" role="group" aria-label="Širina pregleda">
        {DEVICES.map((d) => (
          <button key={d.width} type="button" className="secondary" aria-pressed={width === d.width} onClick={() => setWidth(d.width)}>
            {d.name} ({d.width} px)
          </button>
        ))}
      </div>
      <p className="muted">Pregled prikazuje sačuvane izmene; gosti ih vide tek posle objave.</p>
      {/* A fixed height: the page scrolls inside the frame, so its "Back to top" appears there. */}
      <div style={{ overflowX: 'auto' }}>
        <iframe key={revision} title="Pregled sajta" src={src} width={width} height={800} style={{ border: '1px solid #d0d5dd', display: 'block' }} />
      </div>
    </section>
  );
}
