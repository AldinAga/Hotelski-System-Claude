'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { formatDay, formatRsd, nightsBetween, nightsLabel } from '@/lib/format';
import { REQUEST_STATUS_LABELS, requestsMessage, SOURCE_LABELS, waitingLabel } from '@/lib/requests-messages';
import type { BookingRequestList, BookingRequestView } from '@/lib/requests-types';
import type { RatePlan } from '@/lib/types';
import { BookingRequestActions } from './booking-request-actions';

type Filter = 'new' | 'all';

/**
 * The front desk queue of booking requests from the website, widget and API.
 * New ones first, oldest first; a request waiting past the reply time is
 * marked late, and one whose nights are no longer free says so before anyone
 * tries to confirm it.
 */
export function BookingRequestsList() {
  const [filter, setFilter] = useState<Filter>('new');
  const [list, setList] = useState<BookingRequestList | null>(null);
  const [plans, setPlans] = useState<RatePlan[]>([]);
  const [error, setError] = useState<string | null>(null);
  // A confirm whose price differs: kept here, since the reload drops the confirmed card from "Novi".
  const [differs, setDiffers] = useState<BookingRequestView | null>(null);

  const load = useCallback(async () => {
    try {
      const [l, p] = await Promise.all([
        api<BookingRequestList>(filter === 'new' ? '/booking-requests?status=new' : '/booking-requests'),
        api<RatePlan[]>('/rate-plans'),
      ]);
      setList(l);
      setPlans(p);
      setError(null);
    } catch (err) {
      setError(requestsMessage(err));
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="stack" aria-labelledby="requests-title">
      <h2 id="requests-title" className="visually-hidden">
        Zahtevi gostiju
      </h2>
      <div className="row" role="group" aria-label="Prikaz">
        <button type="button" aria-pressed={filter === 'new'} onClick={() => setFilter('new')}>
          Novi
        </button>
        <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
          Svi
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div role="status">{differs && <PriceDiffers r={differs} />}</div>
      {!list && !error && <p className="muted">Učitavanje…</p>}
      {list && list.requests.length === 0 && <p className="muted">{filter === 'new' ? 'Nema novih zahteva.' : 'Nema zahteva.'}</p>}
      {list?.requests.map((r) => (
        <RequestCard
          key={r.id}
          r={r}
          list={list}
          plans={plans}
          onDone={(decided) => {
            setDiffers(decided.priceDiffers ? decided : null);
            void load();
          }}
        />
      ))}
    </section>
  );
}

/** The booked price is not the one the guest saw online: the front desk settles it with the guest. */
function PriceDiffers({ r }: { r: BookingRequestView }) {
  return (
    <p className="error">
      Rezervacija {r.reservationNumber ?? ''} je potvrđena po ceni {formatRsd(r.bookedTotalMinor ?? 0)}, a gost je online video{' '}
      {formatRsd(r.quotedTotalMinor ?? 0)}. Proverite cenu sa gostom.
    </p>
  );
}

function RequestCard({
  r,
  list,
  plans,
  onDone,
}: {
  r: BookingRequestView;
  list: BookingRequestList;
  plans: RatePlan[];
  onDone: (decided: BookingRequestView) => void;
}) {
  const title = `${r.guest.firstName} ${r.guest.lastName}`;
  const isNew = r.status === 'new';
  const late = isNew && r.waitingMinutes >= list.replyHours * 60;
  const nights = nightsBetween(r.arrival, r.departure);
  return (
    <article className="card stack" aria-label={title}>
      <h3>
        {title} <span className="muted">({REQUEST_STATUS_LABELS[r.status]})</span>
      </h3>
      <p>
        {formatDay(r.arrival)} – {formatDay(r.departure)} ({nightsLabel(nights)}), {r.unitTypeName ?? r.unitName ?? 'nepoznata jedinica'},
        odraslih {r.adults}, dece {r.children}
        {r.quotedTotalMinor !== null && <>. Cena koju je gost video: {formatRsd(r.quotedTotalMinor)}</>}
      </p>
      <p className="muted">
        {r.guest.email}
        {r.guest.phone && `, ${r.guest.phone}`} · jezik {r.language} · preko: {SOURCE_LABELS[r.source] ?? r.source}
      </p>
      {r.note && <p>Napomena gosta: {r.note}</p>}
      {isNew && (
        <p className={late ? 'is-late' : undefined}>
          Čeka {waitingLabel(r.waitingMinutes)}
          {late && ' — kasni odgovor'}
        </p>
      )}
      {isNew && r.stillAvailable === false && (
        <p className="error">Soba više nije slobodna.</p>
      )}
      {r.reservationNumber && r.reservationId && (
        <p>
          Rezervacija <a href={`/rezervacije/${r.reservationId}`}>{r.reservationNumber}</a>
        </p>
      )}
      {r.priceDiffers && <PriceDiffers r={r} />}
      {isNew && (
        <BookingRequestActions
          requestId={r.id}
          guaranteeOptions={list.guaranteeOptions}
          ratePlans={plans}
          publicRatePlanId={list.publicRatePlanId}
          onDone={onDone}
        />
      )}
    </article>
  );
}
