'use client';

import { licenceBlockedBy } from '@/lib/licence-texts';
import { useLicenceAccess } from '@/lib/use-read-only';

/** "Nova rezervacija" in the top menu: plain text, not a link, while changes are refused (safe mode, suspension). */
export function NewReservationLink() {
  const { mode, lock } = useLicenceAccess();
  if (mode !== 'full') {
    return (
      <span className="nav-disabled" aria-disabled="true" title={`${licenceBlockedBy(mode, lock)}: nova rezervacija nije moguća.`}>
        Nova rezervacija
      </span>
    );
  }
  return <a href="/rezervacije/nova">Nova rezervacija</a>;
}
