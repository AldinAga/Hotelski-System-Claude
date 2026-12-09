'use client';

import { useModules } from '@/lib/use-modules';

/** "Zahtevi" (online booking requests) is in the menu only with hotel.booking_engine. Task 6 adds the count of new ones. */
export function RequestsMenu() {
  const modules = useModules();
  return modules.has('hotel.booking_engine') ? <a href="/zahtevi">Zahtevi</a> : null;
}
