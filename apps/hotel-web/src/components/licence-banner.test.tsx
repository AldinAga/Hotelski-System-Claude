import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { navigation } from '@/lib/api';
import { mockFetch } from '@/test/fetch-mock';
import { LicenceBanner } from './licence-banner';

const BASE = { activated: true, modules: ['hotel.core'], limits: {} };

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('LicenceBanner', () => {
  it('LicenceBanner u EXPIRED prikazuje tekst sigurnog režima', async () => {
    mockFetch({ 'GET /api/licence': { body: { ...BASE, state: 'EXPIRED', validUntil: '2026-09-01T00:00:00Z' } } });
    render(<LicenceBanner />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Licenca je istekla. Sistem radi u sigurnom režimu: pregled je dozvoljen, izmene nisu.',
    );
  });

  it('GRACE says until when the system keeps working', async () => {
    mockFetch({
      'GET /api/licence': {
        body: { ...BASE, state: 'GRACE', validUntil: '2026-10-20T10:00:00Z', graceUntil: '2026-11-03T10:00:00Z' },
      },
    });
    render(<LicenceBanner />);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Licenca je istekla. Sistem radi bez ograničenja do 3.11.2026. Obnovite licencu na vreme.',
    );
  });

  it.each([
    ['unknown_key', 'Licenca nije ispravna: ključ kojim je potpisana nije poznat ovoj instalaciji. Obratite se podršci.'],
    ['wrong_product', 'Licenca nije ispravna: izdata je za drugi proizvod. Obratite se podršci.'],
    ['clock_rollback', 'Licenca nije ispravna: sat na serveru je pomeren unazad. Proverite vreme na serveru.'],
    ['licensing_not_configured', 'Licenciranje na serveru nije podešeno. Obratite se podršci.'],
    ['signature_invalid', 'Licenca nije ispravna. Obratite se podršci.'],
    [undefined, 'Licenca nije ispravna. Obratite se podršci.'],
  ])('INVALID with reason %s says what is wrong', async (reason, text) => {
    mockFetch({ 'GET /api/licence': { body: { ...BASE, state: 'INVALID', reason } } });
    render(<LicenceBanner />);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('never mentions the last contact: that line is only on the licence page', async () => {
    mockFetch({
      'GET /api/licence': { body: { ...BASE, state: 'GRACE', graceUntil: '2026-11-03T10:00:00Z', lastContactAt: '2020-01-01T00:00:00Z' } },
    });
    render(<LicenceBanner />);
    expect(await screen.findByRole('status')).not.toHaveTextContent(/veza/i);
  });

  it('shows nothing while the licence is valid', async () => {
    const calls = mockFetch({ 'GET /api/licence': { body: { ...BASE, state: 'VALID' } } });
    const { container } = render(<LicenceBanner />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container).toBeEmptyDOMElement();
  });
});
