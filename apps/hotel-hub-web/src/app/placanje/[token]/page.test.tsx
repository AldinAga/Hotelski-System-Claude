import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatAmount, safeReturn } from '../payment-text';
import PaymentPage from './page';

const TOKEN = 'tok_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const LINK = { status: 'pending', amountMinor: 1_250_000, currency: 'RSD', reservationNumber: 'R-2026-000123', expiresAt: '2026-12-11T09:00:00Z', language: 'sr' };

function hubAnswers(status: number, body: unknown) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const page = (token = TOKEN) => PaymentPage({ params: Promise.resolve({ token }) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('payment page /placanje/[token]', () => {
  it("shows the hotel's amount and reservation, the card-data notice, the pay button and Back to top (Serbian)", async () => {
    const fetchMock = hubAnswers(200, LINK);
    render(await page());
    // jsdom has a window, so hubFetch takes the browser base (/api/hub); on the server it is HUB_API_URL.
    expect(fetchMock).toHaveBeenCalledWith(`/api/hub/v1/payments/links/${TOKEN}`, expect.anything());
    expect(screen.getByRole('heading', { level: 1, name: 'Plaćanje karticom' })).toBeInTheDocument();
    expect(screen.getByText('12.500,00 RSD')).toBeInTheDocument();
    expect(screen.getByText('R-2026-000123')).toBeInTheDocument();
    expect(screen.getByText(/Podatke kartice unosite na stranici platnog servisa\. Oni ne prolaze kroz hotel/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Plati karticom' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('lang', 'sr-Latn');
  });

  it('a paid link shows the outcome and no pay button; English for an English link', async () => {
    hubAnswers(200, { ...LINK, status: 'paid', language: 'en' });
    render(await page());
    expect(screen.getByRole('status')).toHaveTextContent('Your payment has been received.');
    expect(screen.queryByRole('button', { name: /Pay by card/ })).toBeNull();
    expect(screen.getByText('12,500.00 RSD')).toBeInTheDocument();
    expect(screen.getByLabelText('Back to top', { selector: 'button' })).toBeInTheDocument();
    // W-M5: the page is marked with the link's language even when the provider returns without ?lang=en.
    expect(screen.getByRole('main')).toHaveAttribute('lang', 'en');
  });

  // Mutation (reasoned, not run): drop `cancelled` from PAY_TEXT: t[link.status] is undefined, the pay button shows, both checks fail.
  it('a link the hotel withdrew (cancelled) says so, in both languages, and has no pay button', async () => {
    hubAnswers(200, { ...LINK, status: 'cancelled' });
    render(await page());
    expect(screen.getByRole('status')).toHaveTextContent('Hotel je povukao ovaj link. Za novi link javite se hotelu.');
    expect(screen.queryByRole('button', { name: 'Plati karticom' })).toBeNull();
    hubAnswers(200, { ...LINK, status: 'cancelled', language: 'en' });
    render(await page());
    expect(screen.getByText('The hotel has withdrawn this link. Please contact the hotel for a new link.')).toBeInTheDocument();
  });

  it('after a real licence expiry a pending link is shown with a notice and no pay button', async () => {
    hubAnswers(200, { ...LINK, licence: 'expired' });
    render(await page());
    expect(screen.getByText('12.500,00 RSD')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Plaćanje i prijava trenutno nisu dostupni');
    expect(screen.queryByRole('button', { name: 'Plati karticom' })).toBeNull();
  });

  it('the hub answering 404 (unknown, foreign or unlicensed link) is the not-found page', async () => {
    hubAnswers(404, { code: 'not_found', message: 'Nije pronađeno.', details: null });
    await expect(page()).rejects.toThrow(/NEXT_(HTTP_ERROR_FALLBACK;404|NOT_FOUND)/);
  });

  it('amounts are formatted from integers; the mock returns only to a payment page path', () => {
    expect([formatAmount(5, 'sr'), formatAmount(100, 'sr'), formatAmount(123_456_789, 'en')]).toEqual(['0,05 RSD', '1,00 RSD', '1,234,567.89 RSD']);
    expect(safeReturn(`/placanje/${TOKEN}`)).toBe(`/placanje/${TOKEN}`);
    for (const bad of [undefined, 'https://evil.example/placanje/x', '//evil.example', `/placanje/${TOKEN}/../x`, '/placanje/short']) {
      expect(safeReturn(bad)).toBe('/');
    }
  });
});
