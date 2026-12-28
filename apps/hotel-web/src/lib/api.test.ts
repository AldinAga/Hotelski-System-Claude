import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { api, ApiError, checkSetup, navigation, publicApi } from './api';
import { conflictText } from './ical-messages';
import type { IcalConflict, IcalConflictKind } from './ical-types';
import { MESSAGES, messageFor } from './messages';

const go = () => navigation.go;

/** The error codes a hotel-api source file can throw: DomainError('code') and reasons returned as values. */
function codesIn(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const codes: string[] = [];
  for (const m of text.matchAll(/DomainError\(\s*'([a-z_]+)'/g)) codes.push(m[1]);
  // Reasons returned as values and thrown by the caller (stay dates, quote).
  for (const m of text.matchAll(/reason: '([a-z_]+)'/g)) codes.push(m[1]);
  return codes;
}

beforeEach(() => {
  vi.spyOn(navigation, 'go').mockImplementation(() => undefined);
  window.history.replaceState(null, '', '/podesavanja/jedinice');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('api', () => {
  it('calls the API through the same-origin /api prefix and sends JSON', async () => {
    const calls = mockFetch({ 'POST /api/unit-types': { status: 201, body: { id: 't1' } } });
    const out = await api<{ id: string }>('/unit-types', { method: 'POST', body: JSON.stringify({ code: 'DBL' }) });
    expect(out).toEqual({ id: 't1' });
    expect(calls).toEqual([{ method: 'POST', url: '/api/unit-types', body: { code: 'DBL' } }]);
  });

  it('401 vodi na /prijava', async () => {
    mockFetch({ 'GET /api/units': apiError(401, 'session_required') });
    const err = await api('/units').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, code: 'session_required' });
    expect(go()).toHaveBeenCalledWith('/prijava');
  });

  it('a 401 from the sign-in call itself stays on the page (totp_required is an answer, not a lost session)', async () => {
    window.history.replaceState(null, '', '/');
    mockFetch({ 'POST /api/auth/login': apiError(401, 'totp_required') });
    const err = await api('/auth/login', { method: 'POST', body: '{}' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401, code: 'totp_required' });
    expect(go()).not.toHaveBeenCalled();
  });

  it('a non-401 error does not navigate', async () => {
    mockFetch({ 'GET /api/units': apiError(403, 'safe_mode_blocked') });
    await expect(api('/units')).rejects.toMatchObject({ status: 403, code: 'safe_mode_blocked' });
    expect(go()).not.toHaveBeenCalled();
  });

  it('GET /setup/status with activated: false leads to /aktivacija', async () => {
    mockFetch({ 'GET /api/setup/status': { body: { activated: false, hasOwner: false, hasProperty: false } } });
    await api('/setup/status');
    expect(go()).toHaveBeenCalledWith('/aktivacija');
  });

  it('GET /setup/status with hasOwner: false leads to /aktivacija', async () => {
    mockFetch({ 'GET /api/setup/status': { body: { activated: true, hasOwner: false, hasProperty: false } } });
    await api('/setup/status');
    expect(go()).toHaveBeenCalledWith('/aktivacija');
  });

  it('410 on /setup/status means set up: checkSetup says done and nothing navigates', async () => {
    mockFetch({ 'GET /api/setup/status': apiError(410, 'setup_done') });
    expect(await checkSetup()).toBe('done');
    expect(go()).not.toHaveBeenCalled();
  });

  it('turns a failed network call into network_error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(api('/units')).rejects.toMatchObject({ status: 0, code: 'network_error' });
  });
});

describe('publicApi (pages without a session)', () => {
  it('a 401 stays an error for the page: no redirect to /prijava', async () => {
    window.history.replaceState(null, '', '/ciscenje/x');
    mockFetch({ 'GET /api/public/cleaning/x': apiError(401, 'session_required') });
    await expect(publicApi('/public/cleaning/x')).rejects.toMatchObject({ status: 401 });
    expect(go()).not.toHaveBeenCalled();
  });

  it('a 404 is an ApiError and nothing navigates', async () => {
    mockFetch({ 'GET /api/public/cleaning/x': apiError(404, 'not_found') });
    await expect(publicApi('/public/cleaning/x')).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect(go()).not.toHaveBeenCalled();
  });
});

describe('messageFor', () => {
  it('uses the dictionary text, not the server message, and fills in details', () => {
    const err = new ApiError(409, 'no_availability', 'server text', { day: '2026-12-24' });
    expect(messageFor(err)).toBe('Nema slobodnih jedinica za 24.12.2026.');
  });

  // Safe mode still lets check-out, payment, documents and the day close through (SAFE_MODE_ALLOWED in
  // hotel-api safe-mode.ts), so "no changes" was wrong: the refusal is about this action.
  // Review of #18, finding 5: through messageFor with the code as the API sends it (licence.guard.ts), against the
  // literal text, so neither a renamed key nor a changed dictionary entry passes.
  it('has the safe-mode text, true to what safe mode still allows', () => {
    expect(messageFor(new ApiError(403, 'safe_mode_blocked', 'server text', null))).toBe(
      'Licenca je istekla. U sigurnom režimu ova radnja nije dozvoljena; pregled, odjava gostiju, naplata, računi i zatvaranje dana i dalje rade.',
    );
    expect(MESSAGES.safe_mode_blocked).not.toMatch(/izmene nisu/);
  });

  it('falls back to the server message for an unknown code', () => {
    expect(messageFor(new ApiError(500, 'something_new', 'Serverska poruka.', null))).toBe('Serverska poruka.');
  });

  it('unit_has_stays points to where a stay can be moved, and says an untyped one cannot be', () => {
    const text = MESSAGES.unit_has_stays;
    expect(text).toMatch(/stranici rezervacije/);
    expect(text).toMatch(/bez tipa/);
    expect(text).toMatch(/otkaž/);
    expect(text).not.toMatch(/Prvo ga premestite na drugu jedinicu, pa ponovo/);
  });

  it('covers the refusals of the request guard (src/http.ts in hotel-api)', () => {
    const http = readFileSync(resolve(__dirname, '../../../hotel-api/src/http.ts'), 'utf8');
    const codes = [...http.matchAll(/refuse\(\s*res,\s*\d+,\s*'([a-z_]+)'/g)].map((m) => m[1]);
    expect(codes.sort()).toEqual(['origin_refused', 'unsupported_media_type']);
    for (const code of codes) expect(MESSAGES[code], code).toBeTruthy();
  });

  it('covers every refusal of the licence guard (licence.guard.ts in hotel-api), each in its own Serbian words', () => {
    const guard = readFileSync(resolve(__dirname, '../../../hotel-api/src/licensing/licence.guard.ts'), 'utf8');
    const block = /const MESSAGES[^{]*\{([\s\S]*?)\n\};/.exec(guard)?.[1] ?? '';
    const codes = [...block.matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]);
    // The scan read the guard: its six refusals (SPEC section 7), licence_suspended and licence_revoked, not an empty list.
    expect([...codes].sort()).toEqual(
      ['expired_hard_lock', 'invalid_license', 'licence_revoked', 'licence_suspended', 'module_not_licensed', 'not_activated', 'route_not_classified', 'safe_mode_blocked'],
    );
    for (const code of codes) expect(MESSAGES[code], code).toBeTruthy();
    expect(messageFor(new ApiError(403, 'module_not_licensed', 'server text', { module: 'hotel.b2b', action: 'company.view' }))).toBe(
      'Modul „Firme i agencije“ nije uključen u licencu. Za uključivanje se obratite podršci.',
    );
    // A module the screen has no name for keeps the plain sentence.
    expect(messageFor(new ApiError(403, 'module_not_licensed', 'server text', { module: 'hotel.x', action: 'x.view' }))).toBe(
      'Ovaj modul nije uključen u licencu.',
    );
  });

  // "MCP ne sme da dira novac": a key's cancel of a reservation with a payment is 409 api_key_reservation_has_payment.
  // Mutation: drop api_key_reservation_has_payment from MESSAGES (messageFor falls back to the server text).
  it('a key refused to cancel a paid reservation gets its own sentence', () => {
    expect(messageFor(new ApiError(409, 'api_key_reservation_has_payment', 'server text', null))).toBe(
      'Rezervaciju sa uplatom ne može da otkaže MCP ključ. Otkažite je u recepciji.',
    );
  });

  it('covers every refusal of a unit change', () => {
    for (const code of ['unit_has_blocks', 'unit_has_stays', 'inventory_conflict', 'scope_not_priced', 'setup_token_invalid']) {
      expect(MESSAGES[code], code).toBeTruthy();
    }
  });

  it('covers every code the reservation screens can receive, read from the API source', () => {
    const api = resolve(__dirname, '../../../hotel-api/src');
    const codes = new Set<string>();
    for (const file of [
      'reservations/reservations.service.ts',
      'reservations/stay-dates.ts',
      'inventory/inventory.service.ts',
      'rates/rates.service.ts',
      'rates/quote.ts',
      'common/input.ts',
      // The night audit: the close dialog and the closed-day screens (Task 12).
      'business-day/night-audit.service.ts',
      'business-day/business-day.service.ts',
      'business-day/settings.service.ts',
      // The legal profile form (Task 12).
      'legal/legal-profile.service.ts',
      // Check-in, check-out and the guests of a stay (Task 10).
      'stays/stay-lifecycle.service.ts',
      'guests/guests.service.ts',
      // The folio and its documents (Task 11).
      'folio/folio.service.ts',
      'folio/documents.service.ts',
      // Housekeeping and the cleaners' links (phase 2, Task 3).
      'housekeeping/housekeeping.service.ts',
      'housekeeping/cleaners.service.ts',
      // Maintenance issues and their unit blocks (phase 2, Task 4).
      'maintenance/maintenance.service.ts',
      'inventory/unit-blocks.service.ts',
      // The POS link (phase 2, Task 6 and 7).
      'pos-link/pos-link.service.ts',
      'pos-link/pos-device.guard.ts',
    ]) {
      for (const c of codesIn(resolve(api, file))) codes.add(c);
    }
    // A floor, so a broken pattern cannot pass with nothing found.
    expect(codes.size).toBeGreaterThanOrEqual(20);
    // Not error codes: 'maintenance' is the block reason the maintenance service passes on; 'reservation_cancelled' and 'no_show' are the reasons
    // of the card_link.cancel message the hotel sends the hub (it never reaches a screen).
    const NOT_ERROR_CODES = new Set(['maintenance', 'reservation_cancelled', 'no_show']);
    expect([...codes].filter((c) => !NOT_ERROR_CODES.has(c) && !MESSAGES[c])).toEqual([]);
  });

  it('covers every code of the folio and the documents, read from their two services', () => {
    const folio = resolve(__dirname, '../../../hotel-api/src/folio');
    const codes = [...new Set([...codesIn(resolve(folio, 'folio.service.ts')), ...codesIn(resolve(folio, 'documents.service.ts'))])];
    // The scan must really find the folio's own codes, or an empty scan would pass.
    expect(codes).toEqual(
      expect.arrayContaining([
        'folio_closed',
        'idempotency_key_reused',
        'refund_exceeds_credit',
        'line_already_reversed',
        'payment_already_voided',
        'document_empty',
        'document_not_found',
      ]),
    );
    expect(codes.filter((c) => !MESSAGES[c])).toEqual([]);
  });

  it('covers every code of converting a channel block and of the iCal conflicts (calendar, phase 4i)', () => {
    const ical = resolve(__dirname, '../../../hotel-api/src/ical');
    const codes = [...new Set([...codesIn(resolve(ical, 'ical-convert.service.ts')), ...codesIn(resolve(ical, 'ical-conflicts.service.ts'))])];
    // The scan must find the codes the calendar shows, or an empty scan would pass.
    expect(codes).toEqual(
      expect.arrayContaining(['ical_event_not_found', 'ical_event_ended', 'unit_taken', 'ical_conflict_not_found', 'ical_conflict_automatic']),
    );
    expect(codes.filter((c) => !MESSAGES[c])).toEqual([]);
    // The manual refresh under an expired licence (ical-sync.scheduler.ts) is shown by its own message.
    const scheduler = readFileSync(resolve(ical, 'ical-sync.scheduler.ts'), 'utf8');
    expect(scheduler).toContain("'licence_expired_refresh'");
    expect(MESSAGES.licence_expired_refresh).toMatch(/Licenca je istekla/);
  });

  it('covers every code of the MCP keys screen, read from the service (auth/mcp-keys.service.ts)', () => {
    const codes = [...new Set(codesIn(resolve(__dirname, '../../../hotel-api/src/auth/mcp-keys.service.ts')))];
    // The scan must find the screen's own codes, or an empty scan would pass.
    expect(codes).toEqual(expect.arrayContaining(['mcp_key_not_found', 'session_required']));
    expect(codes.filter((c) => !MESSAGES[c])).toEqual([]);
  });

  // Mutation: delete one of the e-Turista entries from MESSAGES -> the filter names it.
  it('covers every code of the e-Turista list, read from the service (eturista/eturista.service.ts)', () => {
    const codes = [...new Set(codesIn(resolve(__dirname, '../../../hotel-api/src/eturista/eturista.service.ts')))];
    // The scan must find the list's own codes, or an empty scan would pass.
    expect(codes).toEqual(expect.arrayContaining(['stay_guest_not_found', 'eturista_status_final', 'eturista_not_reported', 'eturista_guest_in_house']));
    expect(codes.filter((c) => !MESSAGES[c])).toEqual([]);
  });

  // Mutation: delete one of the users entries from MESSAGES -> the filter names it.
  it('covers every code of the users screen, read from the service and the password check', () => {
    const auth = resolve(__dirname, '../../../hotel-api/src/auth');
    const codes = [...new Set([...codesIn(resolve(auth, 'users.service.ts')), ...codesIn(resolve(auth, 'password.ts'))])];
    // The scan must find the screen's own codes, or an empty scan would pass.
    expect(codes).toEqual(
      expect.arrayContaining(['role_not_allowed', 'user_not_found', 'cannot_modify_self', 'email_taken', 'totp_not_applicable', 'actor_changed', 'password_too_short']),
    );
    expect(codes.filter((c) => !MESSAGES[c])).toEqual([]);
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'role' }))).toBe('Proverite polje „Uloga“.');
  });

  // Mutation: drop the limit_exceeded branch of licenceRefusal -> the plain template comes back without "Korisnici".
  it('limit_exceeded names the full limit (details.key of assertLimit), and an unknown key keeps the plain text', () => {
    const full = new ApiError(403, 'limit_exceeded', 'x', { key: 'users', limit: 10, wanted: 11 });
    expect(messageFor(full)).toBe('Licenca dozvoljava najviše 10 (Korisnici), a traženo je 11. Za više se obratite podršci.');
    const unknown = new ApiError(403, 'limit_exceeded', 'x', { key: 'constructor', limit: 2, wanted: 3 });
    expect(messageFor(unknown)).toBe('Licenca dozvoljava najviše 2 (traženo 3). Za više se obratite podršci.');
  });

  it('has a banner text for every iCal conflict kind of the API', () => {
    const src = readFileSync(resolve(__dirname, '../../../hotel-api/src/ical/ical-conflicts.service.ts'), 'utf8');
    const union = /export type IcalConflictKind =([^;]+);/.exec(src)?.[1] ?? '';
    const kinds = [...union.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(kinds).toContain('rrule_ignored');
    for (const kind of kinds) {
      const c: IcalConflict = {
        id: 'c', feedId: 'f', unitId: 'u', unitName: 'Soba 1', channel: 'airbnb', kind: kind as IcalConflictKind,
        nightFrom: '2027-01-12', nightTo: '2027-01-14', stayId: null, reservationId: null, reservationNumber: null,
        detectedAt: '2026-12-20T14:00:00Z',
      };
      expect(conflictText(c)).toMatch(/Soba 1/);
    }
  });
  it('refund_exceeds_credit shows the credit in dinars', () => {
    expect(messageFor(new ApiError(422, 'refund_exceeds_credit', 'x', { creditMinor: 150050 }))).toBe(
      'Povraćaj ne može biti veći od preplate na foliju (1.500,50 RSD).',
    );
  });

  it('a folio field in validation_failed is named as the dialogs name it', () => {
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'amountMinor' }))).toBe('Proverite polje „Iznos“.');
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'vatRateBp' }))).toBe('Proverite polje „PDV stopa“.');
  });

  it('a stay field in validation_failed is named as the form names it', () => {
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'stays[0].adults' }))).toBe('Proverite polje „Odrasli“.');
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'holder.firstName' }))).toBe('Proverite polje „Ime“.');
  });

  it('check_in_wrong_day names both days; once the arrival is behind the open day it does not tell to close it', () => {
    const ahead = new ApiError(409, 'check_in_wrong_day', 'x', { arrival: '2026-11-13', businessDate: '2026-11-12' });
    expect(messageFor(ahead)).toBe(
      'Dolazak je 13.11.2026, a poslovni dan je 12.11.2026. Zatvorite poslovni dan pre prijave gosta.',
    );
    const behind = new ApiError(409, 'check_in_wrong_day', 'x', { arrival: '2026-11-11', businessDate: '2026-11-12' });
    expect(messageFor(behind)).toBe(
      'Dolazak je bio 11.11.2026, a poslovni dan je 12.11.2026. Prijava na dan dolaska više nije moguća.',
    );
  });

  it('folio_balance_open shows the amount in dinars', () => {
    expect(messageFor(new ApiError(409, 'folio_balance_open', 'x', { balanceMinor: 500000 }))).toBe(
      'Saldo folija nije nula (5.000,00 RSD). Naplatite ili vratite razliku pre odjave.',
    );
  });

  it('the day close refusals name their days as D.M.YYYY', () => {
    expect(messageFor(new ApiError(409, 'business_day_in_future', 'x', { day: '2026-11-03', today: '2026-11-02' }))).toBe(
      'Poslovni dan 3.11.2026 još nije počeo (danas je 2.11.2026) i ne može da se zatvori.',
    );
    expect(messageFor(new ApiError(409, 'business_day_mismatch', 'x', { open: '2026-11-03' }))).toBe(
      'Otvoren je drugi poslovni dan (3.11.2026). Osvežite prikaz.',
    );
  });

  it('the settings fields are named as the forms name them', () => {
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'autoCloseTime' }))).toBe('Proverite polje „Vreme automatskog zatvaranja“.');
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'vatRatesBp' }))).toBe('Proverite polje „Dozvoljene stope za zaduženja“.');
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'taxId' }))).toBe('Proverite polje „PIB“.');
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'noShowCharge' }))).toBe('Proverite polje „Kad gost ne dođe“.');
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'accommodationVatBp' }))).toBe('Proverite polje „PDV stopa smeštaja“.');
    expect(messageFor(new ApiError(422, 'validation_failed', 'x', { field: 'day' }))).toBe('Proverite polje „Poslovni dan“.');
  });

  it('the dictionary has no Cyrillic letters', () => {
    expect(Object.values(MESSAGES).filter((t) => /[\u0400-\u04FF]/.test(t))).toEqual([]);
  });

  it('no_availability names the night as D.M.YYYY', () => {
    expect(messageFor(new ApiError(409, 'no_availability', 'x', { day: '2026-12-02' }))).toBe('Nema slobodnih jedinica za 2.12.2026.');
  });
});

describe('api: a request that never answers (W5)', () => {
  /** A fetch that never answers and rejects the way a browser does once its signal aborts. */
  function hangingFetch() {
    const seen: Array<AbortSignal | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        seen.push(init?.signal ?? undefined);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'TimeoutError')));
        });
      }),
    );
    return seen;
  }

  const realTimeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  /** Browsers from before 2022 have no AbortSignal.timeout. */
  function withoutAbortSignalTimeout() {
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true, writable: true });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (realTimeout) Object.defineProperty(AbortSignal, 'timeout', realTimeout);
  });

  it('asks for a 30 second timeout and shows the network error when it fires', async () => {
    const manual = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(manual.signal);
    const seen = hangingFetch();
    const pending = api('/stays/s1/folio/payments', { method: 'POST', body: '{}' }).catch((e: unknown) => e);
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(seen[0]).toBe(manual.signal);
    manual.abort();
    const err = await pending;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: 'network_error' });
    expect(messageFor(err)).toBe('Server nije dostupan. Proverite vezu i pokušajte ponovo.');
  });

  it('where AbortSignal.timeout is missing, a timer of 30 seconds aborts the request', async () => {
    vi.useFakeTimers();
    withoutAbortSignalTimeout();
    hangingFetch();
    let result: unknown = 'pending';
    const pending = api('/units').catch((e: unknown) => (result = e));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(result).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(result).toMatchObject({ status: 0, code: 'network_error' });
  });

  it('the fallback timer is cleared once the answer is in', async () => {
    vi.useFakeTimers();
    withoutAbortSignalTimeout();
    mockFetch({ 'GET /api/units': { body: [] } });
    await api('/units');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a body that stalls after the headers is cut off by the same timeout', async () => {
    const manual = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(manual.signal);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => ({
        ok: true,
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            const abort = () => reject(new DOMException('aborted', 'AbortError'));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener('abort', abort);
          }),
      })),
    );
    const pending = api('/units').catch((e: unknown) => e);
    manual.abort();
    expect(await pending).toMatchObject({ status: 0, code: 'network_error' });
  });
});
