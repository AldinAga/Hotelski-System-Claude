'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { formatDay, isDay } from '@/lib/format';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import {
  RESERVATION_LIST_LIMIT,
  RESERVATION_STATUS_LABELS,
  STAY_STATUS_LABELS,
  type BoardStay,
  type FrontDeskBoard,
  type ReservationSummary,
} from '@/lib/types';
import { useLicenceAccess } from '@/lib/use-read-only';
import { TextField } from './form-fields';

const TRUNCATED_BOARD = 'Neka lista je presečena na 500 redova; prikazan je samo njen prvi deo.';
const TRUNCATED_SEARCH = `Lista je presečena na prvih ${RESERVATION_LIST_LIMIT} rezervacija. Suzite pretragu.`;
const LATE_HELP =
  'Ovi gosti su trebali da stignu pre izabranog dana, a poslovni dan nije zatvoren. Ostaju na spisku dok se ne prijave ili dok se dan ne zatvori.';

function StayRow({ stay }: { stay: BoardStay }) {
  return (
    <li className="board-row">
      <a href={`/rezervacije/${stay.reservationId}`}>
        {stay.number} – {stay.guest}
      </a>
      <span>{stay.unitName ?? 'Jedinica nije dodeljena'}</span>
      <span className="muted">
        {formatDay(stay.arrival)} – {formatDay(stay.departure)}
      </span>
      <span className="badge">{STAY_STATUS_LABELS[stay.status]}</span>
    </li>
  );
}

function StayList({ title, stays, empty, help }: { title: string; stays: BoardStay[]; empty: string; help?: string }) {
  // Named by its heading, so a screen reader lists each board section as a region (like the search below).
  const headingId = useId();
  return (
    <section className="card stack" aria-labelledby={headingId}>
      <h2 id={headingId}>
        {title} ({stays.length})
      </h2>
      {help && <p className="help">{help}</p>}
      {stays.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="list">
          {stays.map((s) => (
            <StayRow key={s.stayId} stay={s} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Arrivals, late arrivals, departures and guests in the house of one day (GET /front-desk/board). Read only:
 * there are no commands here, so safe mode changes nothing on this screen. A suspended or revoked licence leaves only the
 * guests in the house (FrontDeskService.board, inHouseOnly): the empty arrivals list then says why.
 */
export function FrontDeskBoardView() {
  const licence = useLicenceAccess();
  const [picked, setPicked] = useState<string | null>(null);
  const [board, setBoard] = useState<FrontDeskBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const b = await api<FrontDeskBoard>(picked ? `/front-desk/board?day=${picked}` : '/front-desk/board');
      // Only the latest request paints: an older day must not overwrite a newer one.
      if (mine !== seq.current) return;
      setBoard(b);
      setError(null);
    } catch (err) {
      if (mine === seq.current) setError(messageFor(err));
    }
  }, [picked]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="stack">
      <div className="row">
        <label>
          Dan
          <input
            type="date"
            value={picked ?? board?.day ?? ''}
            onChange={(e) => {
              if (!isDay(e.target.value)) return;
              // The old day's guests must not stay on screen if the new day fails to load.
              setBoard(null);
              setError(null);
              setPicked(e.target.value);
            }}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!board && !error && <p className="muted">Učitavanje…</p>}
      {board && (
        <>
          {board.truncated && (
            <p role="status" className="notice">
              {TRUNCATED_BOARD}
            </p>
          )}
          {board.overdueArrivals.length > 0 && (
            <StayList title="Kasni dolasci" stays={board.overdueArrivals} empty="" help={LATE_HELP} />
          )}
          <StayList
            title="Dolasci"
            stays={board.arrivals}
            empty={
              licence.lock
                ? `${licenceBlockedBy(licence.mode, licence.lock)}: dolasci se ne prikazuju, samo gosti u kući.`
                : 'Nema dolazaka za ovaj dan.'
            }
          />
          <StayList title="Odlasci" stays={board.departures} empty="Nema odlazaka za ovaj dan." />
          <StayList title="U kući" stays={board.inHouse} empty="Trenutno nema gostiju u kući." />
        </>
      )}
    </div>
  );
}

/** Search over GET /reservations?q= (number, guest name, e-mail, phone, channel id). */
export function ReservationSearch() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<ReservationSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const term = q.trim();
    const mine = ++seq.current;
    if (!term) {
      setResults(null);
      setError(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    try {
      const rows = await api<ReservationSummary[]>(`/reservations?q=${encodeURIComponent(term)}`);
      if (mine !== seq.current) return;
      setResults(rows);
      setError(null);
    } catch (err) {
      if (mine === seq.current) {
        setResults(null);
        setError(messageFor(err));
      }
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="search-title">
      <h2 id="search-title">Pretraga rezervacija</h2>
      <form className="row" role="search" onSubmit={(e) => void submit(e)}>
        <div className="grow">
          <TextField id="reservation-q" label="Broj, ime gosta, e-pošta ili telefon" value={q} onChange={setQ} maxLength={100} />
        </div>
        <button type="submit" disabled={busy}>
          Traži
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {results && results.length === 0 && <p className="muted">Nema rezervacija</p>}
      {results && results.length > 0 && (
        <>
          {results.length >= RESERVATION_LIST_LIMIT && (
            <p role="status" className="notice">
              {TRUNCATED_SEARCH}
            </p>
          )}
          <ul className="list">
            {results.map((r) => (
              <li key={r.id} className="board-row">
                <a href={`/rezervacije/${r.id}`}>
                  {r.number} – {r.holderName}
                </a>
                <span className="muted">
                  {formatDay(r.arrival)} – {formatDay(r.departure)}
                </span>
                <span className="badge">{RESERVATION_STATUS_LABELS[r.status] ?? r.status}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
