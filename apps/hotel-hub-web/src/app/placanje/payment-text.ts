// Texts and formatting of the card payment pages (Task 14), Serbian (Latin)
// and English. The language is the link's, chosen by the hotel.

import { GUEST_UNAVAILABLE } from '@/lib/unavailable-text';

export type PayLang = 'sr' | 'en';

export const payLang = (language: string): PayLang => (language === 'sr' ? 'sr' : 'en');

/** 1250000 as '12.500,00 RSD' (sr) or '12,500.00 RSD' (en); integer arithmetic only. */
export function formatAmount(minor: number, lang: PayLang): string {
  const digits = String(Math.abs(minor)).padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'sr' ? '.' : ',');
  return `${minor < 0 ? '-' : ''}${whole}${lang === 'sr' ? ',' : '.'}${digits.slice(-2)} RSD`;
}

/** The mock page sends the guest back only to a payment page path; anything else goes to the root (no open redirect). */
export function safeReturn(raw: string | undefined): string {
  return raw && /^\/placanje\/[A-Za-z0-9_-]{20,100}$/.test(raw) ? raw : '/';
}

export function formatUntil(iso: string, lang: PayLang): string {
  return new Intl.DateTimeFormat(lang === 'sr' ? 'sr-Latn-RS' : 'en-GB', {
    timeZone: 'Europe/Belgrade',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

export const PAY_TEXT = {
  sr: {
    title: 'Plaćanje karticom',
    reservation: 'Rezervacija',
    amount: 'Iznos',
    validUntil: 'Link važi do',
    pay: 'Plati karticom',
    cardData: 'Podatke kartice unosite na stranici platnog servisa. Oni ne prolaze kroz hotel ni kroz ovaj sajt.',
    paid: 'Uplata je primljena. Hvala vam.',
    failed: 'Plaćanje nije uspelo. Za novi link javite se hotelu.',
    expired: 'Link je istekao. Za novi link javite se hotelu.',
    cancelled: 'Hotel je povukao ovaj link. Za novi link javite se hotelu.',
    unavailable: GUEST_UNAVAILABLE.sr.portal,
    mockTitle: 'Probni platni servis',
    mockNote: 'Ovo je probna stranica. Kartica se ne unosi i novac se ne skida.',
    mockPay: 'Simuliraj uspešnu uplatu',
    mockFail: 'Simuliraj odbijenu karticu',
  },
  en: {
    title: 'Card payment',
    reservation: 'Reservation',
    amount: 'Amount',
    validUntil: 'This link is valid until',
    pay: 'Pay by card',
    cardData: "You enter your card details on the payment provider's page. They never pass through the hotel or this website.",
    paid: 'Your payment has been received. Thank you.',
    failed: 'The payment did not go through. Please contact the hotel for a new link.',
    expired: 'This link has expired. Please contact the hotel for a new link.',
    cancelled: 'The hotel has withdrawn this link. Please contact the hotel for a new link.',
    unavailable: GUEST_UNAVAILABLE.en.portal,
    mockTitle: 'Test payment provider',
    mockNote: 'This is a test page. No card is entered and no money is taken.',
    mockPay: 'Simulate a successful payment',
    mockFail: 'Simulate a declined card',
  },
} as const;

export const PAGE_STYLE = {
  maxWidth: 560,
  margin: '0 auto',
  padding: '64px 24px',
  fontFamily: 'system-ui, sans-serif',
  lineHeight: 1.6,
} as const;

export const BUTTON_STYLE = {
  font: 'inherit',
  padding: '12px 20px',
  borderRadius: 8,
  border: '1px solid currentColor',
  cursor: 'pointer',
  minHeight: 44,
} as const;
