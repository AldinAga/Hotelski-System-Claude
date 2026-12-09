import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { renderSite } from './render-site';
import { hotelJsonLd, jsonLdScript } from './seo';
import { OPTS, pkg } from './test-fixture';

describe('JSON-LD', () => {
  it('a Hotel with exactly the fields the package has', () => {
    const full = hotelJsonLd(pkg(), OPTS.siteUrl) as Record<string, unknown>;
    expect(full).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'Hotel',
      name: 'Demo Hotel',
      url: `${OPTS.siteUrl}/`,
      telephone: '+381 21 123 456',
      email: 'recepcija@demo-hotel.rs',
      address: { '@type': 'PostalAddress', streetAddress: 'Kej oslobođenja 1', addressLocality: 'Novi Sad' },
      geo: { '@type': 'GeoCoordinates', latitude: 45.2551, longitude: 19.8451 },
    });

    const bare = pkg();
    bare.property = { name: 'Demo Hotel', address: 'Kej oslobođenja 1', city: 'Novi Sad' };
    const ld = hotelJsonLd(bare, OPTS.siteUrl) as Record<string, unknown>;
    expect(ld).not.toHaveProperty('telephone');
    expect(ld).not.toHaveProperty('email');
    expect(ld).not.toHaveProperty('geo');
    expect(ld.name).toBe('Demo Hotel');
    expect(JSON.stringify(ld)).not.toContain('undefined');
  });

  it('the head carries the JSON-LD and the page embeds it once, with < escaped', () => {
    const p = pkg();
    p.property = { ...p.property, name: 'Hotel </script><script>alert(1)</script>' };
    const site = renderSite(p, OPTS)!;
    expect((site.head.jsonLd as { name: string }).name).toBe(p.property.name);
    const out = renderToString(site.body);
    expect(out.match(/application\/ld\+json/g)).toHaveLength(1);
    expect(out).not.toContain('</script><script>alert(1)');
    expect(jsonLdScript({ a: '</script>' })).toBe('{"a":"\\u003c/script>"}');
    expect(JSON.parse(jsonLdScript({ a: '</script>' }))).toEqual({ a: '</script>' });
  });
});

describe('head', () => {
  it('canonical and hreflang are absolute under siteUrl, one per language plus x-default', () => {
    const head = renderSite(pkg(), { ...OPTS, lang: 'en', path: 'kontakt' })!.head;
    expect(head.canonical).toBe(`${OPTS.siteUrl}/en/kontakt`);
    expect(head.alternates).toEqual([
      { lang: 'sr', href: `${OPTS.siteUrl}/kontakt` },
      { lang: 'en', href: `${OPTS.siteUrl}/en/kontakt` },
      { lang: 'x-default', href: `${OPTS.siteUrl}/kontakt` },
    ]);
    for (const a of head.alternates) expect(a.href.startsWith(OPTS.siteUrl)).toBe(true);
    expect(renderSite(pkg(), OPTS)!.head.canonical).toBe(`${OPTS.siteUrl}/`);
    expect(renderSite(pkg({ languages: ['sr'] }), OPTS)!.head.alternates.map((a) => a.lang)).toEqual(['sr', 'x-default']);
  });

  it('title names the page and the hotel; description comes from the page text, at most 160 characters', () => {
    const home = renderSite(pkg(), OPTS)!.head;
    expect(home.title).toBe('Demo Hotel · Dobro došli na Dunav');
    expect(home.description).toBe('Mir uz reku');
    const contact = renderSite(pkg(), { ...OPTS, path: 'kontakt' })!.head;
    expect(contact.title).toBe('Kontakt · Demo Hotel');
    expect(contact.description).toBe('Pišite nam.');
    const long = pkg({ pages: [{ slug: '', title: { sr: 'Početna' }, blocks: [{ id: 't', kind: 'text', hidden: false, text: { sr: 'reč '.repeat(100) } }] }] });
    const d = renderSite(long, OPTS)!.head.description;
    expect(d.length).toBeLessThanOrEqual(160);
    expect(d.endsWith('…')).toBe(true);
    const empty = pkg({ pages: [{ slug: '', title: { sr: 'Početna' }, blocks: [] }] });
    expect(renderSite(empty, OPTS)!.head.description).toBe('Demo Hotel, Novi Sad');
  });
});
