'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { INVALID_LICENCE_REASONS, MESSAGES } from '@/lib/messages';

export interface LicenceSnapshot {
  activated: boolean;
  state: 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID' | 'NOT_ACTIVATED';
  modules: string[];
  limits: Record<string, number | null>;
  validUntil?: string;
  graceUntil?: string;
  reason?: string;
}

/**
 * The licence state from GET /licence, shown above every signed-in screen:
 * GRACE says until when everything still works, EXPIRED that the system is
 * in safe mode (viewing yes, changes no). Nothing while the licence is valid.
 */
export function LicenceBanner() {
  const [licence, setLicence] = useState<LicenceSnapshot | null>(null);

  useEffect(() => {
    let live = true;
    api<LicenceSnapshot>('/licence')
      .then((l) => {
        if (live) setLicence(l);
      })
      // The banner is extra information; the screen shows its own errors.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!licence) return null;
  const text = licenceSentence(licence);
  switch (licence.state) {
    case 'GRACE':
      return (
        <div role="status" className="banner grace">
          {text}
        </div>
      );
    case 'EXPIRED':
    case 'INVALID':
    case 'NOT_ACTIVATED':
      return (
        <div role="alert" className="banner expired">
          {text}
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
  reason?: string | null;
}): string {
  switch (licence.state) {
    case 'GRACE': {
      const until = licence.graceUntil ? ` do ${formatDate(licence.graceUntil)}` : '';
      return `Licenca je istekla. Sistem radi bez ograničenja${until}. Obnovite licencu na vreme.`;
    }
    case 'EXPIRED':
      return MESSAGES.safe_mode_blocked;
    case 'INVALID':
      return (licence.reason && INVALID_LICENCE_REASONS[licence.reason]) || MESSAGES.invalid_license;
    case 'NOT_ACTIVATED':
      return MESSAGES.not_activated;
    default:
      return 'Licenca je važeća.';
  }
}
