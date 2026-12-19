import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BookingConfig, SearchResult } from '@/lib/booking-text';
import { BookingResults } from './booking-results';

const DBL = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f02';
const APT = '0b6f5c1a-2d3e-4f50-8a61-7b8c9d0e1f03';
const CONFIG: BookingConfig = {
  languages: ['sr', 'en'],
  requestReplyHours: 2,
  maxGuests: 4,
  unitTypes: [
    { id: DBL, name: { sr: 'Dvokrevetna soba', en: 'Double room' }, capacity: 2 },
    { id: APT, name: { sr: 'Apartman' }, capacity: 4 },
  ],
  turnstileSiteKey: null,
};
const STAY = { arrival: '2027-07-01', departure: '2027-07-04', adults: 2, children: 0 };

function show(results: SearchResult[], lang: 'sr' | 'en' = 'sr', onChoose = vi.fn()) {
  render(<BookingResults lang={lang} config={CONFIG} stay={STAY} results={results} onChoose={onChoose} />);
  return onChoose;
}

describe('booking results', () => {
  it('rezultat sa reason=min_stay prikazuje „Najmanje N noći" i nema dugme za zahtev', () => {
    show([{ unitTypeId: APT, available: 0, totalMinor: 3_600_000, minStay: 5, reason: 'min_stay' }]);
    expect(screen.getByText('Najmanje 5 noći.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a free type shows an estimated price for the nights, never the number of free units, and opens the request', () => {
    const onChoose = show([{ unitTypeId: DBL, available: 3, totalMinor: 2_400_000, minStay: 1, reason: null }]);
    expect(screen.getByRole('heading', { level: 3, name: 'Dvokrevetna soba' })).toBeInTheDocument();
    expect(screen.getByText(/^Okvirna cena za 3 noći: /)).toHaveTextContent(/24\.000/);
    expect(screen.getByText('Konačnu cenu potvrđujemo u odgovoru na zahtev.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\b3 (slobodn|jedinic)/);
    fireEvent.click(screen.getByRole('button', { name: 'Pošaljite zahtev za: Dvokrevetna soba' }));
    expect(onChoose).toHaveBeenCalledWith(DBL);
  });

  it('every other reason in the guest\'s words, a missing price, English, and nothing found', () => {
    show(
      [
        { unitTypeId: DBL, available: 0, totalMinor: null, minStay: null, reason: 'sold_out' },
        { unitTypeId: APT, available: 1, totalMinor: null, minStay: 1, reason: null },
      ],
      'en',
    );
    expect(screen.getByText('Fully booked for these dates.')).toBeInTheDocument();
    expect(screen.getByText('We confirm the price in our reply.')).toBeInTheDocument();
    // Apartman has no English name: Serbian is shown.
    expect(screen.getByRole('heading', { level: 3, name: 'Apartman' })).toBeInTheDocument();
  });

  it('no result: a sentence, not an empty list', () => {
    show([]);
    expect(screen.getByText(/nemamo slobodan smeštaj/)).toBeInTheDocument();
  });
});
