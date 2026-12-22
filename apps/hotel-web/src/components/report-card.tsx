'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/messages';
import { downloadCsv } from '@/lib/reports';

/** Reads one report; a new path drops the old answer first, so a table never shows another range. */
function useReport<T>(path: string): { data: T | null; error: string | null } {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    api<T>(path)
      .then((data) => live && setState({ path, data, error: null }))
      .catch((err: unknown) => live && setState({ path, data: null, error: messageFor(err) }));
    return () => {
      live = false;
    };
  }, [path]);
  return state?.path === path ? state : { data: null, error: null };
}

/**
 * One card of the reports page: its heading, the "Preuzmi CSV" button and the answer of `path`. The CSV
 * is asked with `csvPath` (the same range and grouping) and saved as `csvFile`; a refusal shows its message
 * and saves nothing. Reading and downloading work in safe mode too: nothing here changes data.
 */
export function ReportCard<T>({
  id,
  title,
  path,
  csvPath,
  csvFile,
  children,
}: {
  id: string;
  title: string;
  path: string;
  csvPath: string;
  csvFile: string;
  children: (data: T) => ReactNode;
}) {
  const { data, error } = useReport<T>(path);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function download() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setCsvError(null);
    try {
      await downloadCsv(csvPath, csvFile);
    } catch (err) {
      setCsvError(messageFor(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="card report-card stack" aria-labelledby={`${id}-heading`}>
      <div className="head-row">
        <h2 id={`${id}-heading`}>{title}</h2>
        <button type="button" className="secondary" disabled={busy} aria-label={`Preuzmi CSV: ${title}`} onClick={() => void download()}>
          Preuzmi CSV
        </button>
      </div>
      {csvError && (
        <p role="alert" className="error">
          {csvError}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!data && !error && (
        <p role="status" className="muted">
          Učitavanje…
        </p>
      )}
      {data && children(data)}
    </section>
  );
}

/** A wide table that scrolls sideways on a narrow screen instead of squeezing: 375 px is the phone. */
export function ReportTable({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="report-scroll" role="region" aria-label={caption} tabIndex={0}>
      <table className="report-table">
        <caption>{caption}</caption>
        {children}
      </table>
    </div>
  );
}
