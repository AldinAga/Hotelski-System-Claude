// The booking page's own words, in Serbian (Latin, with diacritics) and
// English; every other language reads English (as the portal does).

import { pageLang } from './lang';

export type BookingLang = 'sr' | 'en';

export function bookingLang(lang: string | null | undefined): BookingLang {
  return pageLang(lang) === 'sr' ? 'sr' : 'en';
}

/** GET /v1/public/:key/config (docs/contracts/hub-public-api.md). */
export interface BookingConfig {
  languages: string[];
  requestReplyHours: number;
  maxGuests: number;
  unitTypes: Array<{ id: string; name: Record<string, string>; capacity: number }>;
  turnstileSiteKey: string | null;
}

export type Reason = 'closed' | 'sold_out' | 'cta' | 'ctd' | 'min_stay';

/** One row of GET /v1/public/:key/availability. */
export interface SearchResult {
  unitTypeId: string;
  available: number;
  totalMinor: number | null;
  minStay: number | null;
  reason: Reason | null;
}

export interface Stay {
  arrival: string;
  departure: string;
  adults: number;
  children: number;
}

/** "2 sata", "5 sati", "21 sat": Serbian counts. */
function srHours(n: number): string {
  const ten = n % 10;
  const hundred = n % 100;
  if (ten === 1 && hundred !== 11) return `${n} sat`;
  if (ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14)) return `${n} sata`;
  return `${n} sati`;
}

function srNights(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? `${n} noć` : `${n} noći`;
}

/** The unit type's name in the page language, else Serbian, English or the first written. */
export function typeName(name: Record<string, string>, lang: BookingLang): string {
  return name[lang] ?? name.sr ?? name.en ?? Object.values(name)[0] ?? '';
}

/** Minor units of RSD as "24.000 RSD" / "RSD 24,000". */
export function formatPrice(minor: number, lang: BookingLang): string {
  return new Intl.NumberFormat(lang === 'sr' ? 'sr-Latn-RS' : 'en-GB', { style: 'currency', currency: 'RSD', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(minor / 100);
}

export const nightsBetween = (arrival: string, departure: string) => Math.round((Date.parse(departure) - Date.parse(arrival)) / 86_400_000);

export const TEXT = {
  sr: {
    title: 'Rezervišite boravak',
    lead: 'Izaberite datume i broj gostiju. Proveravamo raspoloživost i odgovaramo vam lično.',
    backToSite: 'Nazad na sajt hotela',
    otherLanguage: 'English',
    arrival: 'Dolazak',
    departure: 'Odlazak',
    adults: 'Odrasli',
    children: 'Deca',
    search: 'Proveri raspoloživost',
    searching: 'Proveravamo…',
    results: 'Slobodan smeštaj',
    noResults: 'Za izabrane datume i broj gostiju nemamo slobodan smeštaj. Probajte druge datume.',
    capacity: (n: number) => (n === 1 ? 'Za 1 osobu' : n < 5 ? `Do ${n} osobe` : `Do ${n} osoba`),
    price: (nights: number, price: string) => `Okvirna cena za ${srNights(nights)}: ${price}`,
    priceNote: 'Konačnu cenu potvrđujemo u odgovoru na zahtev.',
    noPrice: 'Cenu potvrđujemo u odgovoru na zahtev.',
    reason: {
      closed: 'Nije dostupno za izabrane datume.',
      sold_out: 'Popunjeno za izabrane datume.',
      cta: 'Dolazak na izabrani dan nije moguć.',
      ctd: 'Odlazak na izabrani dan nije moguć.',
      min_stay: (n: number | null) => (n ? `Najmanje ${srNights(n)}.` : 'Boravak je prekratak.'),
    },
    choose: 'Pošaljite zahtev',
    chooseFor: (name: string) => `Pošaljite zahtev za: ${name}`,
    formTitle: (name: string) => `Zahtev za rezervaciju: ${name}`,
    firstName: 'Ime',
    lastName: 'Prezime',
    email: 'E-pošta',
    phone: 'Telefon (nije obavezno)',
    note: 'Napomena (nije obavezno)',
    notConfirmation: 'Šaljete zahtev za rezervaciju. Hotel proverava raspoloživost i odgovara vam na e-poštu.',
    send: 'Pošalji zahtev',
    sending: 'Šaljemo…',
    cancel: 'Nazad na rezultate',
    received: (hours: number) => `Primili smo vaš zahtev. Odgovaramo u roku od ${srHours(hours)}.`,
    receivedNote: 'Ovo još nije potvrda rezervacije.',
    robot: 'Sačekajte da se završi provera da niste robot, pa pošaljite zahtev.',
    errors: {
      rate_limited: 'Previše pokušaja. Pokušajte ponovo za minut.',
      captcha_failed: 'Provera da niste robot nije uspela. Potvrdite je ponovo i pošaljite zahtev.',
      captcha_unavailable: 'Provera da niste robot trenutno ne radi. Pokušajte ponovo za nekoliko minuta.',
      module_not_licensed: 'Online rezervacije trenutno nisu dostupne. Javite se hotelu telefonom ili e-poštom.',
      not_found: 'Ova stranica za rezervacije više ne važi. Javite se hotelu.',
      idempotency_key_reused: 'Ovaj zahtev je već poslat sa drugim podacima. Osvežite stranicu i pošaljite ga ponovo.',
      validation_failed: 'Proverite unete podatke.',
      failed: 'Slanje nije uspelo. Proverite vezu i pokušajte ponovo.',
      searchFailed: 'Pretraga nije uspela. Proverite vezu i pokušajte ponovo.',
      dates: 'Odlazak mora biti posle dolaska.',
      required: 'Upišite ime, prezime i e-poštu.',
    },
    fields: {
      arrival: 'Dolazak ne može biti u prošlosti.',
      departure: 'Proverite datum odlaska: boravak traje od 1 do 30 noći.',
      adults: 'Za ovaj broj gostiju nemamo odgovarajući smeštaj.',
      'guest.email': 'Upišite ispravnu adresu e-pošte.',
      'guest.phone': 'Proverite broj telefona.',
      'guest.firstName': 'Proverite ime.',
      'guest.lastName': 'Proverite prezime.',
      note: 'Napomena je predugačka.',
    } as Record<string, string>,
  },
  en: {
    title: 'Book your stay',
    lead: 'Choose your dates and the number of guests. We check availability and reply to you in person.',
    backToSite: "Back to the hotel's website",
    otherLanguage: 'Srpski',
    arrival: 'Arrival',
    departure: 'Departure',
    adults: 'Adults',
    children: 'Children',
    search: 'Check availability',
    searching: 'Checking…',
    results: 'Available rooms',
    noResults: 'We have nothing free for these dates and guests. Please try other dates.',
    capacity: (n: number) => (n === 1 ? 'For 1 guest' : `Up to ${n} guests`),
    price: (nights: number, price: string) => `Estimated price for ${nights === 1 ? '1 night' : `${nights} nights`}: ${price}`,
    priceNote: 'We confirm the final price in our reply.',
    noPrice: 'We confirm the price in our reply.',
    reason: {
      closed: 'Not available for these dates.',
      sold_out: 'Fully booked for these dates.',
      cta: 'Arrival is not possible on this day.',
      ctd: 'Departure is not possible on this day.',
      min_stay: (n: number | null) => (n ? `Minimum stay ${n} nights.` : 'The stay is too short.'),
    },
    choose: 'Send a request',
    chooseFor: (name: string) => `Send a request for: ${name}`,
    formTitle: (name: string) => `Booking request: ${name}`,
    firstName: 'First name',
    lastName: 'Last name',
    email: 'E-mail',
    phone: 'Phone (optional)',
    note: 'Note (optional)',
    notConfirmation: 'You are sending a booking request. The hotel checks availability and replies by e-mail.',
    send: 'Send request',
    sending: 'Sending…',
    cancel: 'Back to results',
    received: (hours: number) => `We have received your request. We will reply within ${hours === 1 ? '1 hour' : `${hours} hours`}.`,
    receivedNote: 'This is not yet a booking confirmation.',
    robot: 'Please wait until the check that you are not a robot finishes, then send the request.',
    errors: {
      rate_limited: 'Too many attempts. Please try again in a minute.',
      captcha_failed: 'The check that you are not a robot failed. Please confirm it again and send the request.',
      captcha_unavailable: 'The check that you are not a robot is not working right now. Please try again in a few minutes.',
      module_not_licensed: 'Online booking is not available right now. Please contact the hotel by phone or e-mail.',
      not_found: 'This booking page is no longer valid. Please contact the hotel.',
      idempotency_key_reused: 'This request was already sent with other details. Please reload the page and send it again.',
      validation_failed: 'Please check what you entered.',
      failed: 'Sending failed. Please check your connection and try again.',
      searchFailed: 'The search failed. Please check your connection and try again.',
      dates: 'Departure must be after arrival.',
      required: 'Please enter your first name, last name and e-mail.',
    },
    fields: {
      arrival: 'Arrival cannot be in the past.',
      departure: 'Please check the departure date: a stay is 1 to 30 nights.',
      adults: 'We have no room for this number of guests.',
      'guest.email': 'Please enter a valid e-mail address.',
      'guest.phone': 'Please check the phone number.',
      'guest.firstName': 'Please check the first name.',
      'guest.lastName': 'Please check the last name.',
      note: 'The note is too long.',
    } as Record<string, string>,
  },
};

export type Text = (typeof TEXT)['sr'];

/** The guest's message for a refusal of the hub, by its code (never its status alone: 403 has three meanings). */
export function errorText(t: Text, err: { status: number; code: string | null; details: Record<string, unknown> | null } | null, search = false): string {
  if (!err) return search ? t.errors.searchFailed : t.errors.failed;
  if (err.code === 'validation_failed') {
    const field = typeof err.details?.field === 'string' ? err.details.field : '';
    return t.fields[field] ?? t.errors.validation_failed;
  }
  const known = err.code && Object.prototype.hasOwnProperty.call(t.errors, err.code) ? t.errors[err.code as keyof Text['errors']] : null;
  if (known) return known;
  if (err.status === 429) return t.errors.rate_limited;
  return search ? t.errors.searchFailed : t.errors.failed;
}
