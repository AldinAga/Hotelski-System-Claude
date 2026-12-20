import { parseSitePackage } from '@hotel/hub-protocol';
import { buildSitePackage, type SiteSource } from './site-package';

// buildSitePackage (phase 3, Task 8): one pure function from the stored content
// to the package the hub serves. Every built package must pass the protocol's
// own parser, since Task 11 sends it unchanged.

const TYPE = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02';
const COVER = '11111111-1111-4111-8111-111111111111';
const DRAFT = '22222222-2222-4222-8222-222222222222';
const H = (c: string) => c.repeat(64);

function source(over: Partial<SiteSource> = {}): SiteSource {
  return {
    settings: {
      theme: 'atelier',
      colors: { primary: '#1f2933', accent: '#b08d57' },
      fonts: { heading: 'Cormorant Garamond', body: 'Inter' },
      logoPhotoId: null,
      languages: ['sr', 'en'],
    },
    languageLimit: null,
    property: { name: 'Hotel Dunav', address: 'Kej 1', city: 'Novi Sad', phone: '+381 21 123 456', email: null },
    pages: [
      {
        slug: '',
        title: { sr: 'Početna', en: 'Home' },
        blocks: [
          { id: 'b1', kind: 'hero', hidden: false, title: { sr: 'Dobro došli' }, photo: COVER },
          { id: 'b2', kind: 'story', hidden: true, title: { sr: 'Priča' }, text: { sr: 'Tekst' } },
          { id: 'b3', kind: 'gallery', hidden: false, title: { sr: 'Galerija', en: 'Gallery' }, photos: [COVER, DRAFT] },
          { id: 'b4', kind: 'story', hidden: false, title: { sr: 'Restoran' }, text: { sr: 'Kuhinja' }, photo: DRAFT },
        ],
      },
    ],
    unitTypes: [{ id: TYPE, name: { sr: 'Dvokrevetna soba', en: 'Double room' }, description: { sr: 'Pogled na reku.' }, capacity: 2 }],
    photos: [
      {
        id: COVER,
        caption: { sr: 'Fasada' },
        category: 'Spolja',
        unitTypeId: TYPE,
        width: 1200,
        height: 800,
        variants: [
          { size: 480, sha256: H('a') },
          { size: 960, sha256: H('b') },
        ],
      },
      { id: DRAFT, caption: { en: 'Only English' }, category: 'Spolja', unitTypeId: TYPE, width: 900, height: 600, variants: [{ size: 480, sha256: H('c') }] },
    ],
    ...over,
  };
}

describe('buildSitePackage', () => {
  it('a room without an EN description carries the SR one; the package passes the protocol parser', () => {
    const pkg = buildSitePackage(source());
    expect(pkg.rooms).toEqual([
      {
        unitTypeId: TYPE,
        name: { sr: 'Dvokrevetna soba', en: 'Double room' },
        description: { sr: 'Pogled na reku.', en: 'Pogled na reku.' },
        capacity: 2,
        photos: [COVER],
      },
    ]);
    // Untranslated block text falls back too.
    expect(pkg.pages[0].blocks[0]).toEqual({ id: 'b1', kind: 'hero', hidden: false, title: { sr: 'Dobro došli', en: 'Dobro došli' }, photo: COVER });
    expect(pkg.property).toEqual({ name: 'Hotel Dunav', address: 'Kej 1', city: 'Novi Sad', phone: '+381 21 123 456' });
    expect(parseSitePackage(pkg, 'package')).toEqual(pkg);
  });

  it('a hidden block and a photo without an SR caption stay out, and so does every reference to that photo', () => {
    const pkg = buildSitePackage(source({ settings: { ...source().settings, logoPhotoId: DRAFT } }));
    expect(pkg.pages[0].blocks.map((b) => b.id)).toEqual(['b1', 'b3', 'b4']);
    expect(Object.keys(pkg.photos)).toEqual([COVER]);
    expect(pkg.photos[COVER]).toEqual({
      caption: { sr: 'Fasada', en: 'Fasada' },
      sizes: { '480': H('a'), '960': H('b') },
      category: 'Spolja',
      width: 1200,
      height: 800,
    });
    expect(pkg.pages[0].blocks[1]).toMatchObject({ kind: 'gallery', photos: [COVER] });
    expect(pkg.pages[0].blocks[2]).not.toHaveProperty('photo');
    expect(pkg.brand).not.toHaveProperty('logo');
    expect(pkg.rooms[0].photos).toEqual([COVER]);
    expect(parseSitePackage(pkg, 'package')).toEqual(pkg);
    // Control: with an SR caption the same photo is in, as the logo too.
    const captioned = source({ settings: { ...source().settings, logoPhotoId: DRAFT } });
    captioned.photos[1].caption = { sr: 'Terasa' };
    const full = buildSitePackage(captioned);
    expect(Object.keys(full.photos)).toEqual([COVER, DRAFT]);
    expect(full.brand.logo).toBe(DRAFT);
  });

  it('website_languages = 1 leaves only sr, with no EN text anywhere', () => {
    const pkg = buildSitePackage(source({ languageLimit: 1, settings: { ...source().settings, languages: ['en', 'sr'] } }));
    expect(pkg.languages).toEqual(['sr']);
    expect(JSON.stringify(pkg)).not.toMatch(/"en":/);
    expect(pkg.rooms[0].name).toEqual({ sr: 'Dvokrevetna soba' });
    // A licence without the key is treated as 1 (preflight N04); null is unlimited, 2 keeps both.
    expect(buildSitePackage(source({ languageLimit: undefined })).languages).toEqual(['sr']);
    expect(buildSitePackage(source({ languageLimit: 2 })).languages).toEqual(['sr', 'en']);
    expect(buildSitePackage(source({ languageLimit: null })).languages).toEqual(['sr', 'en']);
  });

  it('a renamed unit type changes the package and leaves the blocks as they were', () => {
    const before = buildSitePackage(source());
    const renamed = source();
    renamed.unitTypes[0].name = { sr: 'Apartman', en: 'Apartment' };
    const after = buildSitePackage(renamed);
    expect(after.rooms[0].name).toEqual({ sr: 'Apartman', en: 'Apartment' });
    expect(after.pages).toEqual(before.pages);
  });

  it('text other modules allow to be longer than the protocol is cut, so the package still parses', () => {
    const long = (n: number) => 'x'.repeat(n);
    const src = source({
      property: { name: long(2000), address: long(2000), city: long(2000), phone: long(50), email: `${long(300)}@a.rs` },
      pages: [{ slug: '', title: { sr: long(2000) }, blocks: [] }],
    });
    src.unitTypes[0].name = { sr: long(2000), en: long(2000) };
    src.unitTypes[0].description = { sr: long(6000) };
    src.photos[0].caption = { sr: long(2000) };
    src.photos[0].category = long(2000);
    const pkg = buildSitePackage(src);
    expect(parseSitePackage(pkg, 'package')).toEqual(pkg);
    expect([pkg.property.name.length, pkg.property.address.length, pkg.property.city.length, pkg.property.phone?.length]).toEqual([200, 300, 100, 40]);
    expect([pkg.rooms[0].name.sr.length, pkg.rooms[0].description.en.length, pkg.photos[COVER].caption.sr.length, pkg.photos[COVER].category.length]).toEqual([
      200, 5000, 500, 100,
    ]);
    expect(pkg.pages[0].title.sr).toHaveLength(300);
    // Text within the limits is left as it is.
    expect(buildSitePackage(source()).property.name).toBe('Hotel Dunav');
  });

  it('a cut never splits an emoji, and an emoji within the limit stays', () => {
    const emoji = '\u{1F600}';
    const split = source({ property: { name: 'Hotel Dunav', address: null, city: `${'x'.repeat(99)}${emoji}y`, phone: null, email: null } });
    const city = buildSitePackage(split).property.city;
    expect(city).toBe('x'.repeat(99));
    expect(() => encodeURIComponent(city)).not.toThrow();
    const fits = `${'x'.repeat(98)}${emoji}`;
    const whole = source({ property: { name: 'Hotel Dunav', address: null, city: fits, phone: null, email: null } });
    expect(buildSitePackage(whole).property.city).toBe(fits);
  });

  it('a block whose text has neither EN nor SR keeps an empty text, never an empty string', () => {
    const empty = source({
      pages: [{ slug: '', title: {}, blocks: [{ id: 'b1', kind: 'story', hidden: false, title: {}, text: {} }] }],
      property: { name: 'Hotel Dunav', address: null, city: null, phone: null, email: 'info@dunav.rs' },
    });
    const pkg = buildSitePackage(empty);
    expect(pkg.pages[0]).toEqual({ slug: '', title: {}, blocks: [{ id: 'b1', kind: 'story', hidden: false, title: {}, text: {} }] });
    expect(pkg.property).toEqual({ name: 'Hotel Dunav', address: '', city: '', email: 'info@dunav.rs' });
  });
});
