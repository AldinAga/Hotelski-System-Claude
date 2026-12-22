// The guest portal's own words, in Serbian (Latin, with diacritics) and English.
// The hotel's guide and house rules come in the languages the hotel wrote; a
// guest whose language is missing reads English, then whatever there is.

import { pageLang } from './lang';

export type PortalLang = 'sr' | 'en';

/** What GET /v1/portal/:token answers (hotel-hub src/portal/portal.service.ts). */
export interface PortalView {
  reservationNumber: string;
  arrival: string;
  departure: string;
  guestCount: number;
  guide: Record<string, string>;
  houseRules: Record<string, string>;
  submitted: boolean;
  /** Set by the hub after a real licence expiry: the guide reads, the check-in is closed. */
  licence?: 'expired';
}

/** The page language as the root layout's <html lang> has it (pageLang); every language but Serbian reads the English page. */
export function portalLang(lang: string | null | undefined): PortalLang {
  return pageLang(lang) === 'sr' ? 'sr' : 'en';
}

/** The hotel's text in the guest's language, else English, else the first one written; null when there is none. */
export function pickText(texts: Record<string, string>, lang: string): string | null {
  return texts[lang] ?? texts.en ?? Object.values(texts)[0] ?? null;
}

/** 2026-12-24 as "24. decembar 2026." / "24 December 2026". */
export function formatStayDay(day: string, lang: PortalLang): string {
  return new Intl.DateTimeFormat(lang === 'sr' ? 'sr-Latn-RS' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
}

export const TEXT = {
  sr: {
    title: 'Online prijava',
    reservation: 'Rezervacija',
    stay: (from: string, to: string) => `Dolazak ${from}, odlazak ${to}`,
    guide: 'Vodič za boravak',
    houseRules: 'Kućni red',
    noGuide: 'Hotel još nije uneo vodič. Sve što vas zanima rado ćemo vam reći na recepciji.',
    guest: (n: number) => `Gost ${n}`,
    firstName: 'Ime',
    lastName: 'Prezime',
    birthDate: 'Datum rođenja (nije obavezno)',
    citizenship: 'Državljanstvo, oznaka zemlje od dva slova, npr. RS (nije obavezno)',
    addGuest: 'Dodaj gosta',
    removeGuest: (n: number) => `Ukloni gosta ${n}`,
    arrivalTime: 'Očekivano vreme dolaska (nije obavezno)',
    acceptRules: 'Pročitao/la sam kućni red i prihvatam ga.',
    submit: 'Pošalji prijavu',
    sending: 'Šaljemo…',
    done: 'Hvala! Prijava je poslata hotelu. Radujemo se vašem dolasku.',
    alreadyDone: 'Online prijava za ovu rezervaciju je već poslata. Radujemo se vašem dolasku.',
    rulesRequired: 'Pre slanja prihvatite kućni red.',
    nameRequired: 'Upišite ime i prezime svakog gosta.',
    invalid: 'Proverite unete podatke.',
    tooMany: (n: number) => `Rezervacija je za najviše ${n} gostiju.`,
    gone: 'Ovaj link više ne važi. Javite se hotelu.',
    unavailable: 'Plaćanje i prijava trenutno nisu dostupni. Javite se hotelu.',
    busy: 'Previše pokušaja. Pokušajte ponovo za minut.',
    failed: 'Slanje nije uspelo. Pokušajte ponovo.',
  },
  en: {
    title: 'Online check-in',
    reservation: 'Reservation',
    stay: (from: string, to: string) => `Arrival ${from}, departure ${to}`,
    guide: 'Your stay guide',
    houseRules: 'House rules',
    noGuide: 'The hotel has not added a guide yet. We are happy to tell you everything at the front desk.',
    guest: (n: number) => `Guest ${n}`,
    firstName: 'First name',
    lastName: 'Last name',
    birthDate: 'Date of birth (optional)',
    citizenship: 'Citizenship, two-letter country code, e.g. GB (optional)',
    addGuest: 'Add a guest',
    removeGuest: (n: number) => `Remove guest ${n}`,
    arrivalTime: 'Expected arrival time (optional)',
    acceptRules: 'I have read the house rules and accept them.',
    submit: 'Send check-in',
    sending: 'Sending…',
    done: 'Thank you! Your check-in has been sent to the hotel. We look forward to welcoming you.',
    alreadyDone: 'The online check-in for this reservation has already been sent. We look forward to welcoming you.',
    rulesRequired: 'Please accept the house rules before sending.',
    nameRequired: 'Please enter the first and last name of every guest.',
    invalid: 'Please check what you entered.',
    tooMany: (n: number) => `The reservation is for at most ${n} guests.`,
    gone: 'This link is no longer valid. Please contact the hotel.',
    unavailable: 'Payment and check-in are not available right now. Please contact the hotel.',
    busy: 'Too many attempts. Please try again in a minute.',
    failed: 'Sending failed. Please try again.',
  },
} as const;
