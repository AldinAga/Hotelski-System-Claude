import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PortalView } from '@/lib/portal-text';
import PortalPage from './page';

const VIEW: PortalView = {
  reservationNumber: 'R-2026-000042',
  arrival: '2026-12-24',
  departure: '2026-12-27',
  guestCount: 2,
  guide: { sr: 'Doručak od 7 do 10.', en: 'Breakfast from 7 to 10.' },
  houseRules: { sr: 'Mir od 22h.' },
  submitted: false,
};

function hubAnswers(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

const open = async (lang?: string) =>
  render(await PortalPage({ params: Promise.resolve({ token: 'T'.repeat(43) }), searchParams: Promise.resolve(lang ? { lang } : {}) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('guest portal page', () => {
  it('shows the guide and the house rules in Serbian, with Back to top in Serbian', async () => {
    const fetch = hubAnswers(200, VIEW);
    await open('sr');
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/v1\/portal\/T{43}$/), expect.anything());
    expect(screen.getByRole('heading', { level: 1, name: 'Online prijava' })).toBeInTheDocument();
    expect(screen.getByText('Doručak od 7 do 10.')).toBeInTheDocument();
    expect(screen.getByText('Mir od 22h.')).toBeInTheDocument();
    expect(screen.getByText(/R-2026-000042/)).toBeInTheDocument();
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toBeInTheDocument();
  });

  it('a guest in another language reads English; house rules only in Serbian fall back to them', async () => {
    hubAnswers(200, VIEW);
    await open('de');
    expect(screen.getByRole('heading', { level: 1, name: 'Online check-in' })).toBeInTheDocument();
    expect(screen.getByText('Breakfast from 7 to 10.')).toBeInTheDocument();
    expect(screen.queryByText('Doručak od 7 do 10.')).toBeNull();
    expect(screen.getByText('Mir od 22h.')).toBeInTheDocument();
    expect(screen.getByLabelText('Back to top', { selector: 'button' })).toBeInTheDocument();
  });

  it('the hotel text is shown as text, never as HTML', async () => {
    hubAnswers(200, { ...VIEW, guide: { en: '<img src=x onerror=alert(1)>' } });
    const { container } = await open('en');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
  });

  it('a link already used shows that the check-in was sent, without the form', async () => {
    hubAnswers(200, { ...VIEW, submitted: true });
    await open('en');
    expect(screen.getByRole('status')).toHaveTextContent('already been sent');
    expect(screen.queryByRole('button', { name: 'Send check-in' })).toBeNull();
  });

  // Mutation: drop `&& !view.submitted` from the page -> a guest who already sent the check-in sees "not available" instead of "already sent".
  it('after a real licence expiry a check-in sent earlier still says it was sent, not that it is unavailable', async () => {
    hubAnswers(200, { ...VIEW, licence: 'expired', submitted: true });
    await open('en');
    expect(screen.getByRole('status')).toHaveTextContent('already been sent');
    expect(screen.queryByText(/not available right now/)).toBeNull();
  });

  it('after a real licence expiry the guide is shown and the check-in form is replaced by a notice', async () => {
    hubAnswers(200, { ...VIEW, licence: 'expired' });
    await open('en');
    expect(screen.getByText('Breakfast from 7 to 10.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('not available right now');
    expect(screen.queryByRole('button', { name: 'Send check-in' })).toBeNull();
  });

  it('an unknown, revoked or expired link is the 404 page', async () => {
    hubAnswers(404, { code: 'not_found', message: 'x', details: null });
    await expect(open('sr')).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  });
});
