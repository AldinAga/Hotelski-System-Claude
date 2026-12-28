'use client';

import { useEffect, useState } from 'react';
import { isRevoked, isSuspended, type LicenceSnapshot } from '@/components/licence-banner';
import { api } from './api';

/**
 * What the licence lets a screen do, from GET /licence:
 * - full: VALID and GRACE, everything;
 * - safe: EXPIRED (safe mode), only the actions in SAFE_MODE_ALLOWED
 *   (hotel-api licensing/safe-mode.ts): viewing, check-out, payment, documents, closing the day;
 * - none: INVALID and NOT_ACTIVATED, the API refuses every change.
 */
export type LicenceMode = 'full' | 'safe' | 'none';

/**
 * Why reading is locked beyond safe mode (hotel-api licence.guard.ts): a suspended or cancelled subscription, or a
 * revoked installation. Only the guests in the house can then be read, checked out, paid and documented.
 */
export type LicenceLock = 'suspended' | 'revoked' | null;

export interface LicenceAccess {
  mode: LicenceMode;
  lock: LicenceLock;
}

function modeOf(state: LicenceSnapshot['state']): LicenceMode {
  if (state === 'EXPIRED') return 'safe';
  if (state === 'INVALID' || state === 'NOT_ACTIVATED') return 'none';
  return 'full';
}

function lockOf(l: LicenceSnapshot): LicenceLock {
  if (isRevoked(l)) return 'revoked';
  return isSuspended(l) ? 'suspended' : null;
}

/**
 * The licence mode and lock, so a screen can disable controls and say why instead of letting the
 * API say 403. Until the answer arrives (or when it fails) the mode is full and there is no lock:
 * the controls stay on and the API still refuses what it must.
 */
export function useLicenceAccess(): LicenceAccess {
  const [access, setAccess] = useState<LicenceAccess>({ mode: 'full', lock: null });
  useEffect(() => {
    let live = true;
    api<LicenceSnapshot>('/licence')
      .then((l) => {
        if (live) setAccess({ mode: modeOf(l.state), lock: lockOf(l) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return access;
}

export function useLicenceMode(): LicenceMode {
  return useLicenceAccess().mode;
}

/**
 * True outside full or under a lock: the screens whose every control is a change disable them all. A revoked
 * installation can still be VALID (mode full), but the guard refuses every change (licence_revoked). The few actions a
 * lock leaves on (check-out, payment, documents, closing the day) live on screens that read useLicenceAccess themselves.
 */
export function useReadOnly(): boolean {
  const { mode, lock } = useLicenceAccess();
  return mode !== 'full' || lock !== null;
}
