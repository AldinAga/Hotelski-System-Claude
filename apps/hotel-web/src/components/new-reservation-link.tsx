'use client';

import { licenceBlockedBy } from '@/lib/licence-texts';
import { useLicenceAccess } from '@/lib/use-read-only';

/**
 * "Nova rezervacija" in the top menu: plain text, not a link, while changes are refused (safe mode, suspension, and a
 * revocation even while the licence is still VALID: the guard answers licence_revoked).
 */
export function NewReservationLink() {
  const { mode, lock, hardLock } = useLicenceAccess();
  if (mode !== 'full' || lock !== null) {
    return (
      <span className="nav-disabled" aria-disabled="true" title={`${licenceBlockedBy(mode, lock, hardLock)}: nova rezervacija nije moguća.`}>
        Nova rezervacija
      </span>
    );
  }
  return <a href="/rezervacije/nova">Nova rezervacija</a>;
}
