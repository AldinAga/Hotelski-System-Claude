'use client';

import { useEffect, useState } from 'react';
import { isRevoked, isSuspended, type LicenceSnapshot } from '@/components/licence-banner';
import { api } from './api';

/**
 * What the licence lets a screen do, from GET /licence:
 * - full: VALID and GRACE, everything;
 * - safe: EXPIRED (safe mode), only the actions in SAFE_MODE_ALLOWED
 *   (hotel-api licensing/safe-mode.ts): viewing, check-out, payment, documents, closing the day;
 * - none: INVALID and NOT_ACTIVATED, and EXPIRED with expiry_mode hard_lock (also suspended or revoked): the API refuses
 *   every change, check-out, payment, documents and the close included (expired_hard_lock).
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
  /** EXPIRED with expiry_mode hard_lock: mode is none, and the reason says the system is locked (licenceBlockedBy). */
  hardLock: boolean;
  pending: boolean;
  modules: string[] | null;
}

const UNKNOWN_ACCESS = { mode: 'full', lock: null, hardLock: false, modules: null } as const;

/**
 * Only an explicit hard_lock: a snapshot without expiryMode stays safe mode, as the screens have always read it. A revoked
 * licence that is still VALID is not a hard lock (the four in-house actions go through the resolver, which allows them).
 */
function isHardLock(l: LicenceSnapshot): boolean {
  return l.state === 'EXPIRED' && l.expiryMode === 'hard_lock';
}

function modeOf(l: LicenceSnapshot): LicenceMode {
  if (isHardLock(l)) return 'none';
  if (l.state === 'EXPIRED') return 'safe';
  if (l.state === 'INVALID' || l.state === 'NOT_ACTIVATED') return 'none';
  return 'full';
}

function lockOf(l: LicenceSnapshot): LicenceLock {
  if (isRevoked(l)) return 'revoked';
  return isSuspended(l) ? 'suspended' : null;
}

/**
 * A screen can wait for the licence read before enabling edits. If the read fails, it can still
 * submit the edit and display any refusal from the API.
 */
export function useLicenceAccess(): LicenceAccess {
  const [access, setAccess] = useState<LicenceAccess>({ ...UNKNOWN_ACCESS, pending: true });
  useEffect(() => {
    let live = true;
    api<LicenceSnapshot>('/licence')
      .then((l) => {
        if (live) setAccess({ mode: modeOf(l), lock: lockOf(l), hardLock: isHardLock(l), pending: false, modules: l.modules });
      })
      .catch(() => {
        if (live) setAccess({ ...UNKNOWN_ACCESS, pending: false });
      });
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
