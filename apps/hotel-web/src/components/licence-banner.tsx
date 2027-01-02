'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { dayInZone, formatDateTime } from '@/lib/format';
import {
  HARD_LOCK_TEXT,
  INVALID_LICENCE_GENERIC,
  INVALID_LICENCE_REASONS,
  REVOKED_HARD_LOCK_TEXT,
  REVOKED_TEXT,
  SAFE_MODE_TEXT,
  SUSPENDED_HARD_LOCK_TEXT,
  SUSPENDED_TEXT,
  renewalFailureText,
  type RenewalError,
} from '@/lib/licence-texts';
import { MESSAGES, ownEntry } from '@/lib/messages';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';

// The sentences live in lib/licence-texts.ts; re-exported because the screens and tests import them from here.
export { HARD_LOCK_TEXT, REVOKED_HARD_LOCK_TEXT, REVOKED_TEXT, SAFE_MODE_TEXT, SUSPENDED_HARD_LOCK_TEXT, SUSPENDED_TEXT };
export type { RenewalError };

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
/** How often the licence is checked while a screen stays open. */
export const REFRESH_MS = 5 * 60_000;

interface LicenceStatus {
  licence: LicenceSnapshot | null;
  pending: boolean;
  /** The last refresh failed: the snapshot may be old (say, a locked one after a renewal), so it does not block editing. */
  stale?: boolean;
}

/** A failed refresh is tried again soon, not after the full REFRESH_MS. */
export const RETRY_MS = 15_000;

const LicenceStatusContext = createContext<LicenceStatus | null>(null);

function useLicenceStatusRead(enabled: boolean): LicenceStatus {
  const [status, setStatus] = useState<LicenceStatus>({ licence: null, pending: true });

  useEffect(() => {
    if (!enabled) return;
    let latestRead = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      clearTimeout(retry);
      const read = ++latestRead;
      api<LicenceSnapshot>('/licence')
        .then((licence) => {
          if (read === latestRead) setStatus({ licence, pending: false });
        })
        .catch(() => {
          if (read !== latestRead) return;
          // A failed read ends the pending state and marks the snapshot stale: the server decides on the save and its
          // refusal is shown, so a hotel that was just renewed is not kept locked by an old snapshot. Tried again soon.
          setStatus((prev) => ({ ...prev, pending: false, stale: true }));
          retry = setTimeout(load, RETRY_MS);
        });
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      latestRead += 1;
      clearTimeout(retry);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);

  return status;
}

export function LicenceStatusProvider({ children }: { children: ReactNode }) {
  const status = useLicenceStatusRead(true);
  return <LicenceStatusContext.Provider value={status}>{children}</LicenceStatusContext.Provider>;
}

export function useLicenceStatus(): LicenceStatus {
  const shared = useContext(LicenceStatusContext);
  const local = useLicenceStatusRead(shared === null);
  return shared ?? local;
}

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
  return <>{renewalFailureText(renewal)}</>;
}

/**
 * The licence state from GET /licence, shown above every signed-in screen and
 * asked again every 5 minutes and when the tab becomes visible: 14, 7 and 1 day
 * before expiry a warning (the first two can be hidden until the next day, the
 * last one cannot), in GRACE until when everything still works, when EXPIRED
 * what still works. Each says who has to act. Every state is a polite status: role="alert" belongs to the
 * refusal of an action on the screen, so the banner never doubles it.
 */
export function LicenceBanner() {
  const { licence } = useLicenceStatus();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [justHidden, setJustHidden] = useState(false);
  const hiddenNote = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    setDismissed(readDismissed());
  }, [licence]);

  // The hide button is gone with the banner: focus goes to the note that replaced it.
  useEffect(() => {
    if (justHidden) hiddenNote.current?.focus();
  }, [justHidden]);

  if (!licence) return null;
  const trial = trialText(licence, new Date());
  // The trial mark sits above the state banner (which stays as it was) on every screen of the shell.
  return (
    <>
      {trial && (
        <div role="status" className="banner grace">
          {trial}
        </div>
      )}
      {stateBanner(licence)}
    </>
  );

  function stateBanner(licence: LicenceSnapshot) {
  // Revoked installation: the signed licence may still be valid, so this comes before its state.
  if (isRevoked(licence)) {
    return (
      <div role="status" className="banner expired">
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
          <div role="status" className="banner expired">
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
        <div role="status" className="banner expired">
          {licenceSentence(licence)}
          <WhatToDo />
          <LastAttempt renewal={licence.renewal} />
        </div>
      );
    case 'INVALID':
      return (
        <div role="status" className="banner expired">
          {licenceSentence(licence)}
        </div>
      );
    case 'NOT_ACTIVATED':
      return (
        <div role="status" className="banner expired">
          {MESSAGES.not_activated}
        </div>
      );
    default:
      return null;
  }
  }
}

/** "danas", "sutra" or "za 12 dana": the day in the property's zone decides today, else whole days rounded up. */
function whenText(until: string | undefined, n: number, now: Date): string {
  if (until && dayInZone(new Date(until)) === dayInZone(now)) return 'danas';
  return n <= 1 ? 'sutra' : `za ${days(n)}`;
}

const daysUntil = (until: string, now: Date) => Math.ceil((Date.parse(until) - now.getTime()) / 86_400_000);

/**
 * The visible mark of a trial subscription (subscriptionStatus 'trial'), else null. Paid, suspended, cancelled and
 * revoked licences get none: the state banner already speaks for them.
 */
export function trialText(licence: LicenceSnapshot, now: Date): string | null {
  if (licence.subscriptionStatus !== 'trial') return null;
  switch (licence.state) {
    case 'VALID':
      // daysLeft comes from hotel-api (VALID only); validUntil only decides "danas".
      return licence.daysLeft === undefined ? null : `Probna verzija, ističe ${whenText(licence.validUntil, licence.daysLeft, now)}.`;
    case 'GRACE':
      return licence.graceUntil
        ? `Probna verzija je istekla, odlaganje ističe ${whenText(licence.graceUntil, daysUntil(licence.graceUntil, now), now)}.`
        : 'Probna verzija je istekla.';
    case 'EXPIRED':
      return 'Probna verzija je istekla.';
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
      return ownEntry(INVALID_LICENCE_REASONS, licence.reason) ?? INVALID_LICENCE_GENERIC;
    case 'NOT_ACTIVATED':
      return MESSAGES.not_activated;
    default:
      return 'Licenca je važeća.';
  }
}
