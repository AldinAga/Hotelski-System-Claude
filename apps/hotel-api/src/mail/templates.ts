import { format, fromMinor } from '@platform/money';

// The e-mails of a reservation, in Serbian (Latin), in the property's own
// voice. The payload is a snapshot taken when the message was queued, so the
// text a guest receives is the text of that moment, however late it is sent.
// Phase 3 adds the mails of booking requests, card links and the guest portal,
// in Serbian and English (payload.language); the CHECK of outbox_message.template
// lists the same names (0021).

export const TEMPLATES = [
  'reservation_confirmed',
  'reservation_cancelled',
  'booking_request_pending',
  'booking_request_alternative',
  'booking_request_declined',
  'booking_request_expired',
  'card_link',
  'portal_invite',
] as const;
export type Template = (typeof TEMPLATES)[number];
export type MailLanguage = 'sr' | 'en';

/** What every payload carries: the dispatcher reads propertyName and propertyEmail (Reply-To). */
export interface PropertyContact {
  propertyName: string;
  propertyEmail: string | null;
  propertyPhone: string | null;
}

/** A booking request from the hub (Task 6). `message` is the front desk's own text: the offer or the reason. */
export interface BookingRequestPayload extends PropertyContact {
  language: MailLanguage;
  guestName: string;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  message: string | null;
}

/** A card payment link (Task 14). `url` is the hub page, `expiresAt` an ISO moment. */
export interface CardLinkPayload extends PropertyContact {
  language: MailLanguage;
  guestName: string;
  reservationNumber: string;
  amountMinor: number;
  url: string;
  expiresAt: string;
}

/** A guest portal invitation (Task 15). */
export interface PortalInvitePayload extends PropertyContact {
  language: MailLanguage;
  guestName: string;
  reservationNumber: string;
  arrival: string;
  departure: string;
  url: string;
  expiresAt: string;
}

export interface PayloadOf {
  reservation_confirmed: ReservationPayload;
  reservation_cancelled: ReservationPayload;
  booking_request_pending: BookingRequestPayload;
  booking_request_alternative: BookingRequestPayload;
  booking_request_declined: BookingRequestPayload;
  booking_request_expired: BookingRequestPayload;
  card_link: CardLinkPayload;
  portal_invite: PortalInvitePayload;
}
export type MailPayload = PayloadOf[Template];

export interface ReservationPayloadStay {
  unitTypeName: string | null;
  unitName: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  totalMinor: number;
}

export interface ReservationPayload extends PropertyContact {
  number: string;
  holderName: string;
  arrival: string;
  departure: string;
  stays: ReservationPayloadStay[];
  totalMinor: number;
}

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** '2026-11-02' as '2.11.2026'. */
export function formatDay(day: string): string {
  const [y, m, d] = day.split('-');
  return `${Number(d)}.${Number(m)}.${y}`;
}

/** 1000000 as '10.000,00 RSD'. */
export function formatMoney(minor: number): string {
  return format(fromMinor(minor, 'RSD'), { symbol: false, code: true });
}

function stayLabel(s: ReservationPayloadStay): string {
  if (s.unitTypeName && s.unitName) return `${s.unitTypeName} (${s.unitName})`;
  return s.unitTypeName ?? s.unitName ?? 'Smeštaj';
}

function stayLine(s: ReservationPayloadStay): string {
  return `${stayLabel(s)}, ${formatDay(s.arrival)} – ${formatDay(s.departure)}, odraslih ${s.adults}, dece ${s.children}: ${formatMoney(s.totalMinor)}`;
}

function contactLine(p: PropertyContact): string | null {
  const parts: string[] = [];
  if (p.propertyEmail) parts.push(`e-poštom ${p.propertyEmail}`);
  if (p.propertyPhone) parts.push(`telefonom ${p.propertyPhone}`);
  return parts.length ? `Možete nas dobiti ${parts.join(' ili ')}.` : null;
}

/** Renders `template`; each template has its own payload type (PayloadOf). */
export function render<T extends Template>(template: T, payload: PayloadOf[T], propertyName: string): RenderedMail {
  // The casts are safe: PayloadOf ties each name to its payload; TypeScript does not narrow a generic by a switch.
  switch (template) {
    case 'reservation_confirmed':
    case 'reservation_cancelled':
      return renderReservation(template, payload as ReservationPayload, propertyName);
    case 'booking_request_pending':
    case 'booking_request_alternative':
    case 'booking_request_declined':
    case 'booking_request_expired':
      return renderLetter(bookingRequestLetter(template, payload as BookingRequestPayload, propertyName), payload as BookingRequestPayload, propertyName);
    case 'card_link':
      return renderLetter(cardLinkLetter(payload as CardLinkPayload, propertyName), payload as CardLinkPayload, propertyName);
    case 'portal_invite':
      return renderLetter(portalInviteLetter(payload as PortalInvitePayload, propertyName), payload as PortalInvitePayload, propertyName);
    default: {
      const unknown: never = template;
      throw new Error(`unknown mail template ${String(unknown)}`);
    }
  }
}

const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** '2026-11-02' as '2.11.2026' (sr) or '2 November 2026' (en). */
function day(lang: MailLanguage, value: string): string {
  if (lang === 'sr') return formatDay(value);
  const [y, m, d] = value.split('-');
  return `${Number(d)} ${EN_MONTHS[Number(m) - 1]} ${y}`;
}

/** An ISO moment as the date and time in Belgrade: '2.11.2026. u 14:05' / '2 November 2026 at 14:05'. */
export function formatMoment(lang: MailLanguage, iso: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Belgrade',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  const date = day(lang, `${parts.year}-${parts.month}-${parts.day}`);
  return lang === 'sr' ? `${date}. u ${parts.hour}:${parts.minute}` : `${date} at ${parts.hour}:${parts.minute}`;
}

/** The parts of a phase 3 mail; renderLetter turns them into text and HTML. */
interface Letter {
  subject: string;
  greeting: string;
  paragraphs: string[];
  /** A guest's own words or the front desk's note, shown as a quote. */
  quote?: string | null;
  link?: { url: string; label: string };
  after?: string[];
}

function guests(lang: MailLanguage, adults: number, children: number): string {
  return lang === 'sr' ? `odraslih ${adults}, dece ${children}` : `adults ${adults}, children ${children}`;
}

function bookingRequestLetter(template: Template, p: BookingRequestPayload, propertyName: string): Letter {
  const sr = p.language === 'sr';
  const span = sr
    ? `od ${day('sr', p.arrival)} do ${day('sr', p.departure)} (${guests('sr', p.adults, p.children)})`
    : `from ${day('en', p.arrival)} to ${day('en', p.departure)} (${guests('en', p.adults, p.children)})`;
  const greeting = sr ? `Dobar dan, ${p.guestName}.` : `Hello ${p.guestName},`;
  switch (template) {
    case 'booking_request_pending':
      return sr
        ? { subject: `Još obrađujemo Vaš upit — ${propertyName}`, greeting, paragraphs: [`Vaš upit za boravak ${span} još obrađujemo.`, 'Javićemo Vam se čim proverimo raspoloživost.'] }
        : { subject: `We are still working on your request — ${propertyName}`, greeting, paragraphs: [`We are still working on your request for a stay ${span}.`, 'We will get back to you as soon as we have checked availability.'] };
    case 'booking_request_alternative':
      return sr
        ? { subject: `Predlog za Vaš boravak — ${propertyName}`, greeting, paragraphs: [`Za boravak ${span} nemamo smeštaj koji ste tražili, ali imamo predlog:`], quote: p.message, after: ['Ako Vam predlog odgovara, odgovorite na ovu poruku i potvrdićemo ga.'] }
        : { subject: `A suggestion for your stay — ${propertyName}`, greeting, paragraphs: [`We cannot offer what you asked for a stay ${span}, but we have a suggestion:`], quote: p.message, after: ['If it suits you, reply to this message and we will confirm it.'] };
    case 'booking_request_declined':
      return sr
        ? { subject: `Odgovor na Vaš upit — ${propertyName}`, greeting, paragraphs: [`Nažalost, za boravak ${span} ne možemo da Vas primimo.`], quote: p.message, after: ['Hvala Vam što ste nam se obratili.'] }
        : { subject: `About your request — ${propertyName}`, greeting, paragraphs: [`Unfortunately we cannot host you for a stay ${span}.`], quote: p.message, after: ['Thank you for contacting us.'] };
    default:
      return sr
        ? { subject: `Vaš upit je istekao — ${propertyName}`, greeting, paragraphs: [`Vaš upit za boravak ${span} je istekao pre nego što smo stigli da ga potvrdimo. Izvinjavamo se.`, 'Ako ste i dalje zainteresovani, pošaljite novi upit ili nam se javite direktno.'] }
        : { subject: `Your request has expired — ${propertyName}`, greeting, paragraphs: [`Your request for a stay ${span} expired before we could confirm it. We apologise.`, 'If you are still interested, send a new request or contact us directly.'] };
  }
}

function cardLinkLetter(p: CardLinkPayload, propertyName: string): Letter {
  const sr = p.language === 'sr';
  const amount = formatMoney(p.amountMinor);
  return sr
    ? {
        subject: `Plaćanje karticom za rezervaciju ${p.reservationNumber} — ${propertyName}`,
        greeting: `Dobar dan, ${p.guestName}.`,
        paragraphs: [`Za rezervaciju ${p.reservationNumber} možete platiti ${amount} karticom, na zaštićenoj stranici:`],
        link: { url: p.url, label: 'Plati karticom' },
        after: [`Link važi do ${formatMoment('sr', p.expiresAt)}.`],
      }
    : {
        subject: `Card payment for reservation ${p.reservationNumber} — ${propertyName}`,
        greeting: `Hello ${p.guestName},`,
        paragraphs: [`You can pay ${amount} for reservation ${p.reservationNumber} by card, on a secure page:`],
        link: { url: p.url, label: 'Pay by card' },
        after: [`The link is valid until ${formatMoment('en', p.expiresAt)}.`],
      };
}

function portalInviteLetter(p: PortalInvitePayload, propertyName: string): Letter {
  const sr = p.language === 'sr';
  return sr
    ? {
        subject: `Online prijava za rezervaciju ${p.reservationNumber} — ${propertyName}`,
        greeting: `Dobar dan, ${p.guestName}.`,
        paragraphs: [
          `Radujemo se Vašem dolasku ${day('sr', p.arrival)} (odlazak ${day('sr', p.departure)}).`,
          'Prijavu možete završiti unapred, a na istoj stranici je i sve što treba da znate o boravku kod nas:',
        ],
        link: { url: p.url, label: 'Otvori online prijavu' },
        after: [`Link važi do ${formatMoment('sr', p.expiresAt)}.`],
      }
    : {
        subject: `Online check-in for reservation ${p.reservationNumber} — ${propertyName}`,
        greeting: `Hello ${p.guestName},`,
        paragraphs: [
          `We look forward to welcoming you on ${day('en', p.arrival)} (departure ${day('en', p.departure)}).`,
          'You can check in ahead of time, and the same page tells you everything you need to know about your stay:',
        ],
        link: { url: p.url, label: 'Open online check-in' },
        after: [`The link is valid until ${formatMoment('en', p.expiresAt)}.`],
      };
}

function contactSentence(lang: MailLanguage, p: PropertyContact): string | null {
  if (lang === 'sr') return contactLine(p);
  const parts: string[] = [];
  if (p.propertyEmail) parts.push(`by e-mail at ${p.propertyEmail}`);
  if (p.propertyPhone) parts.push(`by phone at ${p.propertyPhone}`);
  return parts.length ? `You can reach us ${parts.join(' or ')}.` : null;
}

function renderLetter(letter: Letter, payload: PropertyContact & { language: MailLanguage }, propertyName: string): RenderedMail {
  // A link in a mail is only ever a web page of the hub; anything else is a caller bug, not a link to send.
  if (letter.link && !/^https?:\/\//.test(letter.link.url)) throw new Error('mail link must be an http(s) URL');
  const contact = contactSentence(payload.language, payload);
  const quote = letter.quote?.trim() ? letter.quote.trim() : null;
  const text = [
    letter.greeting,
    '',
    ...letter.paragraphs,
    ...(quote ? ['', ...quote.split('\n').map((l) => `> ${l}`)] : []),
    ...(letter.link ? ['', `${letter.link.label}: ${letter.link.url}`] : []),
    ...(letter.after?.length ? ['', ...letter.after] : []),
    ...(contact ? ['', contact] : []),
    '',
    propertyName,
  ].join('\n');

  const e = escapeHtml;
  const html = [
    '<!doctype html>',
    `<html lang="${payload.language === 'sr' ? 'sr-Latn' : 'en'}"><head><meta charset="utf-8"><title>${e(letter.subject)}</title></head>`,
    '<body style="font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 1.5; color: #1f2933;">',
    `<p>${e(letter.greeting)}</p>`,
    ...letter.paragraphs.map((p) => `<p>${e(p)}</p>`),
    ...(quote ? [`<blockquote style="margin: 0 0 16px; padding-left: 12px; border-left: 3px solid #9aa5b1;">${e(quote).replace(/\n/g, '<br>')}</blockquote>`] : []),
    ...(letter.link
      ? [`<p><a href="${e(letter.link.url)}" style="display: inline-block; padding: 10px 18px; background: #1f2933; color: #ffffff; text-decoration: none; border-radius: 6px;">${e(letter.link.label)}</a></p>`]
      : []),
    ...(letter.after ?? []).map((p) => `<p>${e(p)}</p>`),
    ...(contact ? [`<p>${e(contact)}</p>`] : []),
    `<p>${e(propertyName)}</p>`,
    '</body></html>',
  ].join('\n');

  return { subject: letter.subject, text, html };
}

function renderReservation(template: 'reservation_confirmed' | 'reservation_cancelled', payload: ReservationPayload, propertyName: string): RenderedMail {
  const cancelled = template === 'reservation_cancelled';
  const subject = cancelled
    ? `Otkazana rezervacija ${payload.number} — ${propertyName}`
    : `Potvrda rezervacije ${payload.number} — ${propertyName}`;

  const intro = cancelled
    ? `Otkazali smo rezervaciju ${payload.number} u objektu ${propertyName}.`
    : `Potvrđujemo Vašu rezervaciju ${payload.number} u objektu ${propertyName}.`;
  const dates = [`Dolazak: ${formatDay(payload.arrival)}`, `Odlazak: ${formatDay(payload.departure)}`];
  const stays = payload.stays.map(stayLine);
  const total = `Ukupno: ${formatMoney(payload.totalMinor)}`;
  const outro = cancelled
    ? 'Ako je do otkazivanja došlo greškom, javite nam se.'
    : 'Ako treba nešto da promenimo, javite nam se.';
  const contact = contactLine(payload);

  const text = [
    `Dobar dan, ${payload.holderName}.`,
    '',
    intro,
    '',
    ...dates,
    '',
    'Smeštaj:',
    ...stays,
    total,
    '',
    contact ? `${outro} ${contact}` : outro,
    '',
    propertyName,
  ].join('\n');

  const e = escapeHtml;
  const html = [
    '<!doctype html>',
    '<html lang="sr"><head><meta charset="utf-8"><title>' + e(subject) + '</title></head>',
    '<body style="font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 1.5; color: #1f2933;">',
    `<p>Dobar dan, ${e(payload.holderName)}.</p>`,
    `<p>${e(intro)}</p>`,
    `<p>${dates.map(e).join('<br>')}</p>`,
    '<p><strong>Smeštaj</strong></p>',
    `<ul>${stays.map((s) => `<li>${e(s)}</li>`).join('')}</ul>`,
    `<p><strong>${e(total)}</strong></p>`,
    `<p>${e(contact ? `${outro} ${contact}` : outro)}</p>`,
    `<p>${e(propertyName)}</p>`,
    '</body></html>',
  ].join('\n');

  return { subject, text, html };
}
