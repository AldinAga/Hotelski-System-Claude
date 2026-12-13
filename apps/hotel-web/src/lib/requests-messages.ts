import { ApiError } from './api';
import { messageFor } from './messages';
import type { Guarantee, RequestStatus } from './requests-types';

export const GUARANTEE_LABELS: Record<Guarantee, string> = {
  pay_at_hotel: 'Plaćanje u hotelu',
  card_link: 'Link za plaćanje karticom',
  bank_transfer: 'Uplata na račun',
};

export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  new: 'Novi',
  confirmed: 'Potvrđen',
  offered_alternative: 'Ponuđeno drugo',
  declined: 'Odbijen',
  expired: 'Istekao',
};

export const SOURCE_LABELS: Record<string, string> = { website: 'sajt', widget: 'widget', api: 'API' };

/** Refusals of the request and online settings routes, in the reception's words (messages.ts covers the rest). */
const REQUEST_MESSAGES: Record<string, string> = {
  request_decided: 'O ovom zahtevu je već odlučeno. Osvežite stranicu.',
  request_not_found: 'Zahtev više ne postoji. Osvežite stranicu.',
  no_availability: 'Soba više nije slobodna za tražene noći. Ponudite gostu drugo ili odbijte zahtev.',
};

const FIELD_MESSAGES: Record<string, string> = {
  allowedOrigins: 'Adrese moraju počinjati sa https:// i navesti samo domen (npr. https://hotel.rs), svaka u svom redu.',
  requestExpireHours: 'Rok isteka mora biti duži od roka za odgovor (najviše 720 sati).',
  requestReplyHours: 'Rok za odgovor je od 1 do 168 sati.',
  guaranteeOptions: 'Izaberite bar jednu vrstu garancije.',
  guarantee: 'Ta garancija nije uključena u podešavanjima online rezervacija.',
  unitId: 'Zahtev nema tip jedinice koji postoji kod nas; potvrda nije moguća bez izbora jedinice.',
};

export function requestsMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (REQUEST_MESSAGES[err.code]) return REQUEST_MESSAGES[err.code];
    const field = err.details?.field;
    if (err.code === 'validation_failed' && typeof field === 'string' && FIELD_MESSAGES[field]) return FIELD_MESSAGES[field];
  }
  return messageFor(err);
}

/** 150 as "2 h 30 min", 10 as "10 min". */
export function waitingLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
