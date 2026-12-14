import { ApiError } from './api';
import { messageFor } from './messages';

/** Refusals of the guest portal routes, in the reception's words (messages.ts covers the rest). */
const PORTAL_MESSAGES: Record<string, string> = {
  hub_not_paired: 'Instalacija nije povezana sa hubom. Povežite je u Podešavanja → Hub.',
  reservation_not_open: 'Rezervacija je otkazana ili završena; link za online prijavu se ne šalje.',
  online_checkin_not_found: 'Gost još nije poslao online prijavu.',
};

export function portalMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (PORTAL_MESSAGES[err.code]) return PORTAL_MESSAGES[err.code];
    const field = err.details?.field;
    if (err.code === 'validation_failed' && typeof field === 'string' && field.startsWith('guide')) {
      return 'Vodič: tekst na srpskom ili engleskom, najviše 20.000 znakova.';
    }
    if (err.code === 'validation_failed' && typeof field === 'string' && field.startsWith('houseRules')) {
      return 'Kućni red: tekst na srpskom ili engleskom, najviše 20.000 znakova.';
    }
  }
  return messageFor(err);
}
