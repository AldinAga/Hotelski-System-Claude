import type { Localized } from '@hotel/hub-protocol';

/** The text in `lang`; the package is already merged (EN → SR), so a missing language falls back to SR. */
export function tr(text: Localized | undefined, lang: string): string {
  if (!text) return '';
  return text[lang] ?? text.sr ?? text.en ?? Object.values(text)[0] ?? '';
}

const UI = {
  sr: {
    book: 'Rezervišite',
    bookStay: 'Rezervišite boravak',
    skip: 'Preskoči na sadržaj',
    nav: 'Glavni meni',
    languages: 'Jezik',
    guests: (n: number) => (n === 1 ? 'Za 1 osobu' : n < 5 ? `Do ${n} osobe` : `Do ${n} osoba`),
    phone: 'Telefon',
    email: 'E-pošta',
    address: 'Adresa',
    contact: 'Kontakt',
    showVideo: 'Prikaži video',
    videoNote: 'Video se učitava sa spoljnog servisa koji može da postavi kolačiće. Prikazujemo ga tek kad vi to izaberete.',
  },
  en: {
    book: 'Book now',
    bookStay: 'Book your stay',
    skip: 'Skip to content',
    nav: 'Main menu',
    languages: 'Language',
    guests: (n: number) => (n === 1 ? 'For 1 guest' : `Up to ${n} guests`),
    phone: 'Phone',
    email: 'E-mail',
    address: 'Address',
    contact: 'Contact',
    showVideo: 'Show video',
    videoNote: 'The video comes from an outside service that may set cookies. We load it only when you choose to.',
  },
};

export type Ui = (typeof UI)['sr'];

/** Interface text: Serbian or English (any other language gets English). */
export function ui(lang: string): Ui {
  return lang === 'sr' ? UI.sr : UI.en;
}

export const LANGUAGE_NAMES: Record<string, string> = { sr: 'Srpski', en: 'English', de: 'Deutsch', it: 'Italiano', fr: 'Français', ru: 'Русский' };
