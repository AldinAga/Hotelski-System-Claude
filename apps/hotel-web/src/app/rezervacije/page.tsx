'use client';

import { FrontDeskBoardView, ReservationSearch } from '@/components/front-desk-board';
import { useRole } from '@/lib/use-role';

export default function ReservationsPage() {
  const role = useRole();
  // Housekeeping has no reservation routes (@Roles in hotel-api); until the role is known the API still refuses what it must.
  const allowed = role !== 'housekeeping';
  return (
    <main>
      <h1>Rezervacije</h1>
      {allowed ? (
        <>
          <FrontDeskBoardView />
          <ReservationSearch />
        </>
      ) : (
        <p role="alert" className="error">
          Rezervacije nisu dostupne vašoj ulozi.
        </p>
      )}
    </main>
  );
}
