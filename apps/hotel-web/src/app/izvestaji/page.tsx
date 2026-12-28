'use client';

import { useEffect, useState } from 'react';
import { OccupancyReport } from '@/components/occupancy-report';
import { ReportFilters, type ReportRange } from '@/components/report-filters';
import { RevenueReport } from '@/components/revenue-report';
import { TouristTaxReport } from '@/components/tourist-tax-report';
import { api } from '@/lib/api';
import type { BusinessDayView } from '@/lib/business';
import { addDays, today } from '@/lib/format';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { reportsVisible, type ReportQuery } from '@/lib/reports';
import { useModules } from '@/lib/use-modules';
import { useLicenceAccess } from '@/lib/use-read-only';
import { useRole } from '@/lib/use-role';

/** The current month up to the open business day (the day itself is shown, marked as not closed). */
function defaultRange(openDay: string): ReportRange {
  return { from: `${openDay.slice(0, 8)}01`, last: openDay, granularity: 'day' };
}

/**
 * Reports: occupancy (everyone at the front desk), revenue (owner and manager) and person-nights with the
 * tourist tax (the amount only for owner and manager). Every card is a reading, so an expired licence leaves the
 * page working; it only says so. What a role may not see is not asked for (the API refuses it anyway).
 */
export default function ReportsPage() {
  const role = useRole();
  const modules = useModules();
  const { mode, lock, hardLock } = useLicenceAccess();
  const [range, setRange] = useState<ReportRange | null>(null);
  const [query, setQuery] = useState<ReportQuery | null>(null);
  const visible = reportsVisible(role, modules);

  useEffect(() => {
    let live = true;
    // The open day decides the default range; without it the calendar day does (the page must still open).
    api<BusinessDayView>('/business-day')
      .then((v) => v.day)
      .catch(() => today())
      .then((day) => {
        if (!live) return;
        const initial = defaultRange(day);
        setRange(initial);
        setQuery({ from: initial.from, to: addDays(initial.last, 1), granularity: initial.granularity });
      });
    return () => {
      live = false;
    };
  }, []);

  const known = role !== null && modules.ready;
  const any = visible.occupancy || visible.revenue || visible.tax;

  return (
    <main className="reports">
      <h1 tabIndex={-1}>Izveštaji</h1>
      {/* A suspension, a revocation or hard_lock locks reading too (licence.guard.ts), so only a safe-mode expiry is "samo za pregled". */}
      {lock !== null || hardLock ? (
        <p role="status" className="warn">{`${licenceBlockedBy(mode, lock, hardLock)}: izveštaji nisu dostupni.`}</p>
      ) : (
        mode === 'safe' && (
          <p role="status" className="warn">
            Licenca je istekla: izveštaji su samo za pregled.
          </p>
        )
      )}
      {!known && (
        <p role="status" className="muted">
          Učitavanje…
        </p>
      )}
      {known && !any && <p className="muted">Nijedan izveštaj nije dostupan za vašu ulogu i licencu.</p>}
      {known && any && range && query && (
        <>
          <ReportFilters initial={range} onApply={setQuery} />
          {visible.occupancy && <OccupancyReport query={query} />}
          {visible.revenue && <RevenueReport query={query} />}
          {visible.tax && <TouristTaxReport query={query} />}
        </>
      )}
    </main>
  );
}
