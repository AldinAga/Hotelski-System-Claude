'use client';

import { useState, type FormEvent } from 'react';
import { addDays } from '@/lib/format';
import { rangeProblem, REPORT_MAX_DAYS, type Granularity, type ReportQuery } from '@/lib/reports';

export interface ReportRange {
  from: string;
  /** The last day shown (inclusive): the API's `to` is the day after it. */
  last: string;
  granularity: Granularity;
}

/**
 * The range and the grouping of the reports. "Prikaži" asks for them; it is off, with the reason beside it,
 * while the range is not one the API accepts (at most REPORT_MAX_DAYS days). The cards and their CSV
 * downloads use only what was asked for, never what is typed and not yet applied.
 */
export function ReportFilters({ initial, onApply }: { initial: ReportRange; onApply: (query: ReportQuery) => void }) {
  const [from, setFrom] = useState(initial.from);
  const [last, setLast] = useState(initial.last);
  const [granularity, setGranularity] = useState<Granularity>(initial.granularity);
  const problem = rangeProblem(from, last);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (problem) return;
    onApply({ from, to: addDays(last, 1), granularity });
  }

  return (
    <form className="card report-filters" onSubmit={submit} aria-label="Opseg izveštaja">
      <div className="row">
        <label>
          Od
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />
        </label>
        <label>
          Do (poslednji dan)
          <input type="date" value={last} onChange={(e) => setLast(e.target.value)} required />
        </label>
        <label>
          Grupisanje
          <select value={granularity} onChange={(e) => setGranularity(e.target.value as Granularity)}>
            <option value="day">Po danu</option>
            <option value="month">Po mesecu</option>
          </select>
        </label>
        <button type="submit" disabled={problem !== null}>
          Prikaži
        </button>
      </div>
      {problem !== null ? (
        <p role="alert" className="error">
          {problem}
        </p>
      ) : (
        <p className="muted">{`Najviše ${REPORT_MAX_DAYS} dana odjednom. Grupisanje važi za prihod i noćenja.`}</p>
      )}
    </form>
  );
}
