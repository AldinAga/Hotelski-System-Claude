import { ApiError } from './api';
import { messageFor } from './messages';

/** GET /hub/status (hotel-api src/hub-link/hub-link.service.ts, HubStatus). */
export interface HubStatus {
  paired: boolean;
  connected: boolean;
  /** Why the link is down: a code of HUB_LINK_ERRORS, or null. */
  lastError: string | null;
  /** Messages to the hub still waiting for its answer. */
  pending: number;
  /** Messages the hub refused (nack); they are not sent again. */
  failed: number;
  hubUrl: string | null;
  tenantSlug: string | null;
}

/** Why the installation is not connected (hub_link.last_error). */
export const HUB_LINK_ERRORS: Record<string, string> = {
  hub_unreachable: 'Hub nije dostupan. Pokušavamo ponovo automatski.',
  hub_refused: 'Hub je odbio pristupni ključ ove instalacije. Uparite instalaciju ponovo novim kodom.',
  hub_not_licensed: 'Licenca nije aktivna na hubu. Obratite se podršci.',
  credential_unreadable: 'Sačuvani pristupni ključ ne može da se pročita (promenjen HOTEL_SECRET_KEY). Uparite instalaciju ponovo.',
};

/** Error codes of POST /hub/pair that only this screen receives. */
const HUB_PAIR_ERRORS: Record<string, string> = {
  hub_pairing_failed: 'Hub je odbio kod za uparivanje. Proverite kod: važi jednom i ograničeno vreme.',
  hub_unavailable: 'Hub nije odgovorio. Proverite adresu huba i pokušajte ponovo.',
};

export function hubLinkReason(code: string | null): string {
  return code === null ? '' : HUB_LINK_ERRORS[code] ?? 'Veza sa hubom nije uspostavljena.';
}

export function hubMessageFor(err: unknown): string {
  if (err instanceof ApiError && HUB_PAIR_ERRORS[err.code]) return HUB_PAIR_ERRORS[err.code];
  return messageFor(err);
}
