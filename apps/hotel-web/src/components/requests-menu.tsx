'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { BookingRequestList } from '@/lib/requests-types';
import { useModules } from '@/lib/use-modules';
import { useRole } from '@/lib/use-role';

/**
 * "Zahtevi" (online booking requests) with the number of new ones beside it.
 * Only with hotel.booking_engine, and never for housekeeping (the API refuses
 * it the list). The count is extra information: it says nothing when there
 * are none or the answer fails. Read once per page (the menu links load pages).
 */
export function RequestsMenu() {
  const modules = useModules();
  const role = useRole();
  const [count, setCount] = useState<number | null>(null);
  const shown = modules.has('hotel.booking_engine') && role !== 'housekeeping';

  useEffect(() => {
    if (!shown) return;
    let live = true;
    api<BookingRequestList>('/booking-requests?status=new')
      .then((l) => {
        if (live) setCount(l.requests.length);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [shown]);

  if (!shown) return null;
  return (
    <>
      <a href="/zahtevi">Zahtevi</a>
      {count !== null && count > 0 && <span className="day-badge is-late">{`Novih: ${count}`}</span>}
    </>
  );
}
