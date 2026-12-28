import { formatDateTime } from './format';

/**
 * The one place for every sentence that explains a licence block: the banner, the licence screen and the
 * 403 refusals of the API (messages.ts reads from here). It imports nothing from messages.ts.
 */

export type RenewalError = 'unavailable' | 'refused' | 'not_renewed' | 'invalid_licence';

export const LICENSING_NOT_CONFIGURED = 'Licenciranje na serveru nije podešeno. Obratite se podršci.';

// What still works after expiry follows SAFE_MODE_ALLOWED in hotel-api (safe-mode.ts):
// viewing, check-out, paying and documenting open folios, and closing the day.
export const SAFE_MODE_TEXT =
  'Licenca je istekla. Sistem radi u sigurnom režimu: pregled, odjava gostiju, naplata, izdavanje računa i zatvaranje dana rade; nove rezervacije, prijave gostiju, zaduženja i izmene podešavanja ne rade.';
// hard_lock: the guard refuses every licensed route; only sign-in and this notice work.
export const HARD_LOCK_TEXT =
  'Licenca je istekla i sistem je zaključan: ne rade ni pregled ni bilo koja radnja, osim prijave i ovog obaveštenja.';
// Suspended or cancelled subscription: not an expiry, so viewing is locked too. With safe_mode only the guests already in
// the house can still be checked out, paid, documented and the day closed (SUSPENDED_STILL_ALLOWED in hotel-api
// safe-mode.ts); with hard_lock the guard refuses those as well (expired_hard_lock).
export const SUSPENDED_TEXT =
  'Pretplata je suspendovana ili otkazana. Pregled i nove radnje ne rade. Odjava, naplata i zatvaranje dana su na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti dok se pretplata ne obnovi. Obratite se podršci.';
export const SUSPENDED_HARD_LOCK_TEXT =
  'Pretplata je suspendovana ili otkazana i sistem je zaključan: ne rade ni pregled ni bilo koja radnja, ni odjava ni naplata. Obratite se podršci.';
// Revoked installation (hotel-api reports subscriptionStatus "revoked"): locked like a suspended subscription, whatever
// the signed licence says, until the Admin Panel issues a new licence.
export const REVOKED_TEXT =
  'Instalacija je opozvana. Pregled i nove radnje ne rade. Odjava, naplata i zatvaranje dana su na serveru dozvoljeni, ali se neki ekrani možda neće otvoriti dok se licenca ne obnovi. Obratite se podršci.';
export const REVOKED_HARD_LOCK_TEXT =
  'Instalacija je opozvana i sistem je zaključan: ne rade ni pregled ni bilo koja radnja, ni odjava ni naplata. Obratite se podršci.';

/**
 * The start of a short hint on a disabled control ("<why>: nova rezervacija nije moguća."), from the licence mode and
 * lock of use-read-only.ts: a suspension or a revocation is not an expiry, and an invalid licence is neither. Under
 * hard_lock (useLicenceAccess().hardLock) nothing works, check-out and payment included, and the hint says so.
 */
export function licenceBlockedBy(mode: 'full' | 'safe' | 'none', lock: 'suspended' | 'revoked' | null, hardLock = false): string {
  const locked = hardLock ? ' i sistem je zaključan' : '';
  if (lock === 'suspended') return `Pretplata je suspendovana${locked}`;
  if (lock === 'revoked') return `Instalacija je opozvana${locked}`;
  if (hardLock) return 'Licenca je istekla i sistem je zaključan';
  return mode === 'none' ? 'Licenca nije ispravna' : 'Licenca je istekla';
}

/** The 403 codes of the licence guard (hotel-api licence.guard.ts): whatever the reason, a cleaner reads CLEANER_UNAVAILABLE. */
export const LICENCE_REFUSALS: ReadonlySet<string> = new Set([
  'safe_mode_blocked',
  'expired_hard_lock',
  'licence_suspended',
  'licence_revoked',
  'invalid_license',
  'not_activated',
  'module_not_licensed',
  'route_not_classified',
]);

/** The cleaner's link has no session and no role: she is told to ask the front desk, never anything about the licence. */
export const CLEANER_UNAVAILABLE = 'Čišćenje trenutno nije dostupno. Javite se recepciji.';

export const INVALID_LICENCE_GENERIC ='Licenca nije ispravna. Obratite se podršci.';

/**
 * Why an INVALID licence is invalid: the reasons of the licensing library (InvalidReason) and the local ones of
 * hotel-api (licence.service.ts: licensing_not_configured, memory_corrupt, wrong_product). A reason not listed
 * (or none) falls back to INVALID_LICENCE_GENERIC.
 */
export const INVALID_LICENCE_REASONS: Record<string, string> = {
  bad_format: 'Licenca nije ispravna: zapis licence je oštećen. Obratite se podršci.',
  unknown_key: 'Licenca nije ispravna: ključ kojim je potpisana nije poznat ovoj instalaciji. Obratite se podršci.',
  expired_keyset:
    'Licenca se ne može proveriti: isteklo je poverenje u skup ključeva, a noviji nije stigao. Proverite vezu sa Centralnim adminom ili se obratite podršci.',
  bad_signature: 'Licenca nije ispravna: potpis licence ne odgovara. Obratite se podršci.',
  wrong_installation: 'Licenca nije ispravna: izdata je za drugu instalaciju. Obratite se podršci.',
  wrong_product: 'Licenca nije ispravna: izdata je za drugi proizvod. Obratite se podršci.',
  stale_revision: 'Licenca nije ispravna: instalacija je već videla noviju licencu od ove. Obratite se podršci.',
  bad_dates: 'Licenca nije ispravna: datumi u licenci nisu ispravni. Obratite se podršci.',
  clock_rollback:
    'Sat na serveru je pomeren unazad, pa je licenca zaključana. Proverite datum i vreme na serveru. Licenca se otključava kad sat bude ispravan ili kad stigne nova licenca (do sat vremena).',
  memory_corrupt: 'Licenca se ne može proveriti: sačuvano stanje provere je oštećeno. Obratite se podršci.',
  licensing_not_configured: LICENSING_NOT_CONFIGURED,
};

/** Why the last attempt to get a new licence failed (RenewalError in hotel-api licence.service.ts). */
export const RENEWAL_ERRORS: Record<RenewalError, string> = {
  unavailable: 'Centralni admin nije bio dostupan.',
  refused: 'Centralni admin je odbio zahtev.',
  not_renewed: 'Centralni admin nije izdao novu licencu (pretplata nije produžena).',
  invalid_licence: 'Nova licenca nije prošla proveru i nije prihvaćena; važi prethodna. Obratite se podršci.',
};

/** " Poslednja provera licence <time> nije uspela: <why> Sledeća provera oko <time>." (banner and licence screen). */
export function renewalFailureText(renewal: { lastAttemptAt: string; ok: boolean; error?: RenewalError; nextAttemptAt?: string } | null | undefined): string {
  if (!renewal || renewal.ok) return '';
  const known = renewal.error && Object.hasOwn(RENEWAL_ERRORS, renewal.error) ? RENEWAL_ERRORS[renewal.error] : undefined;
  const why = known ? ` ${known}` : '';
  const next = renewal.nextAttemptAt ? ` Sledeća provera oko ${formatDateTime(renewal.nextAttemptAt)}.` : '';
  return ` Poslednja provera licence ${formatDateTime(renewal.lastAttemptAt)} nije uspela:${why}${next}`;
}
