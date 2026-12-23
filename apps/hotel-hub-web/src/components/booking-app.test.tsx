import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEXT } from '@/lib/booking-text';
import { BookingApp } from './booking-app';

const CONFIG = { languages: ['sr', 'en'], requestReplyHours: 2, maxGuests: 4, unitTypes: [], turnstileSiteKey: null };
const STAY = { arrival: '2027-07-01', departure: '2027-07-04', adults: 2, children: 0 };

afterEach(() => {
  vi.unstubAllGlobals();
});

function hubRefuses(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })),
  );
}

describe('BookingApp: a search refused because the licence ended after the page loaded', () => {
  // Mutation: put the old `<div aria-live="polite">` wrapper around the alert again -> two live regions, the count below is 2.
  // Mutation: remove the focus effect -> the waitFor on focus times out.
  it('shows the dictionary text in exactly one live region and moves the focus to it', async () => {
    hubRefuses(403, { code: 'module_not_licensed' });
    const { container } = render(<BookingApp publicKey="pk_demo_hotel_2026_abcdef" lang="en" config={CONFIG} initial={STAY} embed={false} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(TEXT.en.errors.module_not_licensed);
    expect(container.querySelectorAll('[role="alert"], [role="status"], [aria-live]')).toHaveLength(1);
    await waitFor(() => expect(alert).toHaveFocus());
    // Nothing a guest could read as a licence detail.
    expect(alert.textContent).not.toMatch(/licen|module_not/i);
  });
});
