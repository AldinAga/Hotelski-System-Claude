'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { dayInZone, formatDateTime } from '@/lib/format';
import { INVALID_LICENCE_REASONS, MESSAGES, ownEntry } from '@/lib/messages';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';

export type RenewalError = 'unavailable' | 'refused' | 'not_renewed' | 'invalid_licence';

export interface LicenceSnapshot {
  activated: boolean;
  state: 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID' | 'NOT_ACTIVATED';
  modules: string[];
  limits: Record<string, number | null>;
  validUntil?: string;
  graceUntil?: string;
  /** safe_mode: after graceUntil a short list of actions stays (safe-mode.ts in hotel-api); hard_lock: none. */
  expiryMode?: string;
  /** suspended and cancelled lock reading too (hotel-api licence.guard.ts); the other values change nothing here. */
  subscriptionStatus?: string | null;
  /** VALID only: whole days until validUntil, rounded up. */
  daysLeft?: number;
  /** VALID only: 14, 7 or 1 once that many days (or fewer) are left; null before. */
  expiryWarning?: 14 | 7 | 1 | null;
  /** The last attempt of hotel-api to get a new licence, since it started. */
  renewal?: { lastAttemptAt: string; ok: boolean; error?: RenewalError; nextAttemptAt?: string };
  reason?: string;
}

/** localStorage: "<threshold>:<day>" of the warning hidden for that day. */
export const DISMISS_KEY = 'hotel.licenceWarningDismissed';
/** How often the banner asks again while a screen stays open. */
export const REFRESH_MS = 5 * 60_000;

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

export function isRevoked(licence: { subscriptionStatus?: string | null }): boolean {
  return licence.subscriptionStatus === 'revoked';
}

/**
 * Revoked and also expired in hard_lock: the guard then refuses even the in-house actions (expired_hard_lock).
 * A revoked licence that is still VALID or GRACE keeps them whatever its expiry mode says (licence.guard.ts).
 */
export function isRevokedHardLock(licence: { state: string; expiryMode?: string | null; subscriptionStatus?: string | null }): boolean {
  return isRevoked(licence) && licence.state === 'EXPIRED' && licence.expiryMode !== 'safe_mode';
}

/** True for a subscription the Admin Panel suspended or cancelled (the licence then evaluates as EXPIRED). */
export function isSuspended(licence: { state: string; subscriptionStatus?: string | null }): boolean {
  return licence.state === 'EXPIRED' && (licence.subscriptionStatus === 'suspended' || licence.subscriptionStatus === 'cancelled');
}
const GRACE_THEN_SAFE =
  'a zatim prelazi u siguran režim: pregled, odjava, naplata, računi i zatvaranje dana i dalje rade, a nove rezervacije, prijave gostiju i zaduženja ne.';
const GRACE_THEN_LOCK = 'a zatim se zaključava: neće raditi ni pregled ni bilo koja radnja.';

export const RENEW =
  'Obnovite pretplatu kod dobavljača sistema. Kad je obnovljena, hotel preuzima novu licencu pri sledećoj proveri (na svakih 5 minuta), ako je Centralni admin dostupan.';
export const TELL = 'Obavestite vlasnika ili menadžera.';

const RENEWAL_ERRORS: Record<RenewalError, string> = {
  unavailable: 'Centralni admin nije bio dostupan.',
  refused: 'Centralni admin je odbio zahtev.',
  not_renewed: 'Centralni admin nije izdao novu licencu (pretplata nije produžena).',
  invalid_licence: 'nova licenca nije prošla proveru potpisa i nije prihvaćena.',
};

function days(n: number): string {
  return `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'dan' : 'dana'}`;
}

/** "ističe za 7 dana (31.12.2026 11:00)", the time in the property's zone; within the last 24 hours "manje od 24 sata". */
function expiresIn(daysLeft: number, validUntil: string | undefined): string {
  const at = validUntil ? ` (${formatDateTime(validUntil)})` : '';
  return daysLeft <= 1 ? `Licenca ističe za manje od 24 sata${at}.` : `Licenca ističe za ${days(daysLeft)}${at}.`;
}

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/**
 * What to do, by role: owner and manager renew, everyone else tells them.
 * Asked only while a banner is shown. Nothing while the role is unknown.
 */
function WhatToDo() {
  const role = useRole();
  if (role === null) return null;
  return (
    <>
      {' '}
      {SETTINGS_ROLES.has(role) ? RENEW : TELL}
    </>
  );
}

/** The last failed attempt to get a new licence, when hotel-api knows one. */
function LastAttempt({ renewal }: { renewal: LicenceSnapshot['renewal'] }) {
  if (!renewal || renewal.ok) return null;
  const why = renewal.error ? ` ${RENEWAL_ERRORS[renewal.error]}` : '';
  const next = renewal.nextAttemptAt ? ` Sledeća provera oko ${formatDateTime(renewal.nextAttemptAt)}.` : '';
  return <>{` Poslednja provera licence ${formatDateTime(renewal.lastAttemptAt)} nije uspela:${why}${next}`}</>;
}

/**
 * The licence state from GET /licence, shown above every signed-in screen and
 * asked again every 5 minutes and when the tab becomes visible: 14, 7 and 1 day
 * before expiry a warning (the first two can be hidden until the next day, the
 * last one cannot), in GRACE until when everything still works, when EXPIRED
 * what still works. Each says who has to act.
 */
export function LicenceBanner() {
  const [licence, setLicence] = useState<LicenceSnapshot | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [justHidden, setJustHidden] = useState(false);
  const hiddenNote = useRef<HTMLParagraphElement>(null);
  const live = useRef(true);

  const load = useCallback(() => {
    api<LicenceSnapshot>('/licence')
      .then((l) => {
        if (!live.current) return;
        setDismissed(readDismissed());
        setLicence(l);
      })
      // The banner is extra information; the screen shows its own errors.
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    live.current = true;
    load();
    const timer = setInterval(load, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  // The hide button is gone with the banner: focus goes to the note that replaced it.
  useEffect(() => {
    if (justHidden) hiddenNote.current?.focus();
  }, [justHidden]);

  if (!licence) return null;
  // Revoked installation: the signed licence may still be valid, so this comes before its state.
  if (isRevoked(licence)) {
    return (
      <div role="alert" className="banner expired">
        {licenceSentence(licence)}
      </div>
    );
  }
  switch (licence.state) {
    case 'VALID': {
      const warning = licence.expiryWarning;
      if (!warning || licence.daysLeft === undefined) return null;
      const text = expiresIn(licence.daysLeft, licence.validUntil);
      if (warning === 1) {
        return (
          <div role="alert" className="banner expired">
            {text}
            <WhatToDo />
            <LastAttempt renewal={licence.renewal} />
          </div>
        );
      }
      const key = `${warning}:${dayInZone(new Date())}`;
      if (dismissed === key) {
        return justHidden ? (
          <p ref={hiddenNote} tabIndex={-1} className="sr-only">
            Upozorenje o licenci je sakriveno do sutra.
          </p>
        ) : null;
      }
      const hide = () => {
        try {
          window.localStorage.setItem(DISMISS_KEY, key);
        } catch {
          // Private mode: hidden for this page only.
        }
        setDismissed(key);
        setJustHidden(true);
      };
      return (
        <div role="status" className="banner grace">
          {text}
          <WhatToDo />
          <LastAttempt renewal={licence.renewal} />
          <button type="button" className="banner-dismiss" onClick={hide}>
            Sakrij do sutra
          </button>
        </div>
      );
    }
    case 'GRACE':
      return (
        <div role="status" className="banner grace">
          {licenceSentence(licence)}
          <WhatToDo />
          <LastAttempt renewal={licence.renewal} />
        </div>
      );
    case 'EXPIRED':
      return (
        <div role="alert" className="banner expired">
          {licenceSentence(licence)}
          <WhatToDo />
          <LastAttempt renewal={licence.renewal} />
        </div>
      );
    case 'INVALID':
      return (
        <div role="alert" className="banner expired">
          {licenceSentence(licence)}
        </div>
      );
    case 'NOT_ACTIVATED':
      return (
        <div role="alert" className="banner expired">
          {MESSAGES.not_activated}
        </div>
      );
    default:
      return null;
  }
}

/** The one sentence for a licence state, shared by the banner and the licence screen. */
export function licenceSentence(licence: {
  state: LicenceSnapshot['state'];
  graceUntil?: string | null;
  expiryMode?: string | null;
  subscriptionStatus?: string | null;
  reason?: string | null;
}): string {
  if (isRevoked(licence)) return isRevokedHardLock(licence) ? REVOKED_HARD_LOCK_TEXT : REVOKED_TEXT;
  if (isSuspended(licence)) return licence.expiryMode === 'safe_mode' ? SUSPENDED_TEXT : SUSPENDED_HARD_LOCK_TEXT;
  const safeMode = licence.expiryMode === 'safe_mode';
  switch (licence.state) {
    case 'GRACE': {
      // Review finding 5: the hour too (property time), not only the day.
      const until = licence.graceUntil ? ` do ${formatDateTime(licence.graceUntil)}` : '';
      return `Licenca je istekla. Sistem radi bez ograničenja${until}, ${safeMode ? GRACE_THEN_SAFE : GRACE_THEN_LOCK}`;
    }
    case 'EXPIRED':
      return safeMode ? SAFE_MODE_TEXT : HARD_LOCK_TEXT;
    case 'INVALID':
      return ownEntry(INVALID_LICENCE_REASONS, licence.reason) ?? MESSAGES.invalid_license;
    case 'NOT_ACTIVATED':
      return MESSAGES.not_activated;
    default:
      return 'Licenca je važeća.';
  }
}
