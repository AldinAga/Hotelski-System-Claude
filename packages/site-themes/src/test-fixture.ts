import type { SiteBlock, SitePackage } from '@hotel/hub-protocol';

// Test-only data: one block of every kind, each with a text no other block has,
// so a test can tell which block reached the HTML.
const H = (n: string) => n.repeat(64).slice(0, 64);

export const BLOCKS: SiteBlock[] = [
  { id: 'hero', kind: 'hero', hidden: false, title: { sr: 'Dobro došli na Dunav', en: 'Welcome to the Danube' }, subtitle: { sr: 'Mir uz reku', en: 'Calm by the river' }, photo: 'facade' },
  { id: 'story', kind: 'story', hidden: false, title: { sr: 'Naša priča', en: 'Our story' }, text: { sr: 'Porodični hotel od 1998.', en: 'A family hotel since 1998.' }, photo: 'lobby' },
  { id: 'rooms', kind: 'rooms', hidden: false, title: { sr: 'Sobe i apartmani', en: 'Rooms and suites' }, intro: { sr: 'Izaberite sobu po meri.', en: 'Choose your room.' } },
  { id: 'gallery', kind: 'gallery', hidden: false, title: { sr: 'Galerija', en: 'Gallery' }, photos: ['facade', 'lobby'] },
  { id: 'restaurant', kind: 'restaurant', hidden: false, title: { sr: 'Restoran Kej', en: 'Kej restaurant' }, text: { sr: 'Domaća kuhinja sa reke.', en: 'Local river cuisine.' } },
  { id: 'offers', kind: 'offers', hidden: false, title: { sr: 'Ponude', en: 'Offers' }, items: [{ title: { sr: 'Vikend za dvoje', en: 'Weekend for two' }, text: { sr: 'Dve noći uz doručak.', en: 'Two nights with breakfast.' }, photo: 'lobby' }] },
  { id: 'testimonials', kind: 'testimonials', hidden: false, title: { sr: 'Utisci gostiju', en: 'Guest reviews' }, items: [{ quote: { sr: 'Najlepši pogled u gradu.', en: 'The best view in town.' }, author: 'Jelena M.' }] },
  { id: 'location', kind: 'location', hidden: false, title: { sr: 'Gde smo', en: 'Where we are' }, text: { sr: 'Pet minuta od centra.', en: 'Five minutes from the centre.' } },
  { id: 'faq', kind: 'faq', hidden: false, title: { sr: 'Česta pitanja', en: 'Questions' }, items: [{ question: { sr: 'Ima li parkinga?', en: 'Is there parking?' }, answer: { sr: 'Ima, besplatan.', en: 'Yes, free of charge.' } }] },
  { id: 'text', kind: 'text', hidden: false, text: { sr: 'Kućni ljubimci su dobrodošli.', en: 'Pets are welcome.' } },
];

/** A text that only the given block shows (SR). */
export const MARKER: Record<SiteBlock['kind'], string> = {
  hero: 'Mir uz reku',
  story: 'Porodični hotel od 1998.',
  rooms: 'Izaberite sobu po meri.',
  gallery: 'Hotel sa reke',
  restaurant: 'Domaća kuhinja sa reke.',
  offers: 'Dve noći uz doručak.',
  testimonials: 'Najlepši pogled u gradu.',
  location: 'Pet minuta od centra.',
  faq: 'Ima, besplatan.',
  text: 'Kućni ljubimci su dobrodošli.',
};

export function pkg(over: Partial<SitePackage> = {}): SitePackage {
  return {
    theme: 'grand',
    brand: { logo: 'logo', colors: { primary: '#1F2933', accent: '#B08D57' }, fonts: { heading: 'Cormorant Garamond', body: 'Inter' } },
    languages: ['sr', 'en'],
    defaultLanguage: 'sr',
    pages: [
      { slug: '', title: { sr: 'Početna', en: 'Home' }, blocks: BLOCKS },
      { slug: 'kontakt', title: { sr: 'Kontakt', en: 'Contact' }, blocks: [{ id: 't', kind: 'text', hidden: false, text: { sr: 'Pišite nam.' } }] },
    ],
    property: { name: 'Demo Hotel', address: 'Kej oslobođenja 1', city: 'Novi Sad', phone: '+381 21 123 456', email: 'recepcija@demo-hotel.rs', geo: { lat: 45.2551, lng: 19.8451 } },
    rooms: [
      {
        unitTypeId: '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02',
        name: { sr: 'Dvokrevetna soba', en: 'Double room' },
        description: { sr: 'Pogled na reku.', en: 'River view.' },
        capacity: 2,
        photos: ['lobby'],
      },
    ],
    photos: {
      logo: { caption: { sr: 'Logo hotela', en: 'Hotel logo' }, sizes: { '480': H('a') }, category: 'brand', width: 480, height: 160 },
      facade: { caption: { sr: 'Hotel sa reke', en: 'The hotel from the river' }, sizes: { '480': H('b'), '960': H('c'), '1600': H('d') }, category: 'exterior', width: 1800, height: 1200 },
      lobby: { caption: { sr: 'Lobi', en: 'Lobby' }, sizes: { '480': H('e'), '960': H('f'), '1600': H('1'), '2400': H('2') }, category: 'interior', width: 4000, height: 2667 },
    },
    ...over,
  };
}

export const OPTS = {
  lang: 'sr',
  path: '',
  mediaBase: 'https://media.test/m',
  bookingUrl: 'https://book.test/b/pk_demo',
  siteUrl: 'https://site.test/_t/demo',
};
