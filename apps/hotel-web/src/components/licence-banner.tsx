'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { dayInZone, formatDate } from '@/lib/format';
import { MESSAGES } from '@/lib/messages';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';

export interface LicenceSnapshot {
  activated: boolean;
  state: 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID' | 'NOT_ACTIVATED';
  modules: string[];
  limits: Record<string, number | null>;
  validUntil?: string;
  graceUntil?: string;
  /** safe_mode: after graceUntil viewing stays; hard_lock: everything stops. */
  expiryMode?: string;
  /** VALID only: whole days until validUntil, rounded up. */
  daysLeft?: number;
  /** VALID only: 14, 7 or 1 once that many days (or fewer) are left; null before. */
  expiryWarning?: 14 | 7 | 1 | null;
  reason?: string;
}

/** localStorage: "<threshold>:<day>" of the warning hidden for that day. */
export const DISMISS_KEY = 'hotel.licenceWarningDismissed';

const RENEW = 'Obnovite pretplatu kod dobavljača sistema; nova licenca stiže sama u roku od 5 minuta.';
const TELL = 'Obavestite vlasnika ili menadžera.';

function days(n: number): string {
  return `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'dan' : 'dana'}`;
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

/**
 * The licence state from GET /licence, shown above every signed-in screen:
 * 14, 7 and 1 day before expiry a warning (the first two can be hidden until
 * the next day, the last one cannot), in GRACE until when everything still
 * works, when EXPIRED what is locked. Each says who has to act.
 */
export function LicenceBanner() {
  const [licence, setLicence] = useState<LicenceSnapshot | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<LicenceSnapshot>('/licence')
      .then((l) => {
        if (!live) return;
        setDismissed(readDismissed());
        setLicence(l);
      })
      // The banner is extra information; the screen shows its own errors.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!licence) return null;
  const hardLock = licence.expiryMode === 'hard_lock';
  switch (licence.state) {
    case 'VALID': {
      const warning = licence.expiryWarning;
      if (!warning || licence.daysLeft === undefined) return null;
      const until = licence.validUntil ? ` (${formatDate(licence.validUntil)})` : '';
      const text = `Licenca ističe za ${days(licence.daysLeft)}${until}.`;
      if (warning === 1) {
        return (
          <div role="alert" className="banner expired">
            {text}
            <WhatToDo />
          </div>
        );
      }
      const key = `${warning}:${dayInZone(new Date())}`;
      if (dismissed === key) return null;
      const hide = () => {
        try {
          window.localStorage.setItem(DISMISS_KEY, key);
        } catch {
          // Private mode: hidden for this page only.
        }
        setDismissed(key);
      };
      return (
        <div role="status" className="banner grace">
          {text}
          <WhatToDo />
          <button type="button" className="banner-dismiss" onClick={hide}>
            Sakrij do sutra
          </button>
        </div>
      );
    }
    case 'GRACE': {
      const until = licence.graceUntil ? ` do ${formatDate(licence.graceUntil)}` : '';
      const after = hardLock ? 'se zaključava' : 'prelazi u siguran režim (samo pregled)';
      return (
        <div role="status" className="banner grace">
          {`Licenca je istekla. Sistem radi bez ograničenja${until}, a zatim ${after}.`}
          <WhatToDo />
        </div>
      );
    }
    case 'EXPIRED':
      return (
        <div role="alert" className="banner expired">
          {hardLock ? 'Licenca je istekla i sistem je zaključan: ni pregled ni izmene nisu dozvoljeni.' : MESSAGES.safe_mode_blocked}
          <WhatToDo />
        </div>
      );
    case 'INVALID':
      return (
        <div role="alert" className="banner expired">
          {MESSAGES.invalid_license}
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
