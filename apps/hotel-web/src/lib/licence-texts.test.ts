import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { INVALID_LICENCE_GENERIC, INVALID_LICENCE_REASONS, RENEWAL_ERRORS, REVOKED_HARD_LOCK_TEXT, SUSPENDED_HARD_LOCK_TEXT, licenceBlockedBy, renewalFailureText } from './licence-texts';
import { MESSAGES, messageFor } from './messages';

const API = resolve(__dirname, '../../../hotel-api/src/licensing');
const read = (file: string) => readFileSync(resolve(API, file), 'utf8');

// InvalidReason of @platform/licensing (evaluate-*.d.ts); the local ones are read from licence.service.ts below.
const LIBRARY_REASONS = ['bad_format', 'unknown_key', 'expired_keyset', 'bad_signature', 'wrong_installation', 'stale_revision', 'bad_dates', 'clock_rollback'];

const RAW_CODE = /\b[a-z]+_[a-z_]+\b/;

describe('licence texts: every code and reason ends as a sentence, never as a raw code', () => {
  it('reads the local INVALID reasons from the service (not an empty list)', () => {
    const local = [...read('licence.service.ts').matchAll(/invalid\('([a-z_]+)'\)/g)].map((m) => m[1]);
    expect(local).toEqual(expect.arrayContaining(['licensing_not_configured', 'memory_corrupt', 'wrong_product']));
  });

  it('every INVALID reason (library and local) has its own sentence, not the generic one', () => {
    const local = [...read('licence.service.ts').matchAll(/invalid\('([a-z_]+)'\)/g)].map((m) => m[1]);
    for (const reason of new Set([...LIBRARY_REASONS, ...local])) {
      const text = INVALID_LICENCE_REASONS[reason];
      expect(text, reason).toBeTruthy();
      expect(text, reason).not.toBe(INVALID_LICENCE_GENERIC);
      expect(text, reason).not.toMatch(RAW_CODE);
      // The same sentence comes from a 403 of the guard that carries the reason.
      expect(messageFor(new ApiError(403, 'invalid_license', 'server text', { module: 'hotel.core', action: 'x.view', reason })), reason).toBe(text);
    }
  });

  it('clock_rollback tells the person to check the date and time and when the licence unlocks', () => {
    const text = INVALID_LICENCE_REASONS.clock_rollback;
    expect(text).toMatch(/datum i vreme/);
    expect(text).toMatch(/nova licenca/);
    expect(text).toMatch(/sat vremena/);
  });

  it('an unknown reason (or a prototype key) in a 403 falls back to the generic invalid sentence', () => {
    for (const reason of ['something_new', 'constructor', '__proto__']) {
      expect(messageFor(new ApiError(403, 'invalid_license', '', { reason }))).toBe(INVALID_LICENCE_GENERIC);
    }
    expect(messageFor(new ApiError(403, 'invalid_license', '', null))).toBe(INVALID_LICENCE_GENERIC);
  });

  it('every RenewalError of the service has a sentence on the banner and on the licence screen', () => {
    const union = /export type RenewalError = ([^;]+);/.exec(read('licence.service.ts'))?.[1] ?? '';
    const codes = [...union.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect([...codes].sort()).toEqual(['invalid_licence', 'not_renewed', 'refused', 'unavailable']);
    for (const error of codes) {
      const text = RENEWAL_ERRORS[error as keyof typeof RENEWAL_ERRORS];
      expect(text, error).toBeTruthy();
      expect(text, error).not.toMatch(RAW_CODE);
      const line = renewalFailureText({ lastAttemptAt: '2026-12-21T09:00:00Z', ok: false, error: error as keyof typeof RENEWAL_ERRORS });
      expect(line, error).toContain(text);
    }
  });

  it('renewalFailureText is empty for success, none, and does not break on a code it does not know', () => {
    expect(renewalFailureText(null)).toBe('');
    expect(renewalFailureText({ lastAttemptAt: '2026-12-21T09:00:00Z', ok: true })).toBe('');
    const odd = renewalFailureText({ lastAttemptAt: '2026-12-21T09:00:00Z', ok: false, error: 'constructor' as never });
    expect(odd).toBe(' Poslednja provera licence 21.12.2026 10:00 nije uspela:');
  });

  it('every refusal code of the licence guard becomes a Serbian sentence even with an empty server message', () => {
    const guard = read('licence.guard.ts');
    const block = /const MESSAGES[^{]*\{([\s\S]*?)\n\};/.exec(guard)?.[1] ?? '';
    const codes = [...block.matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThanOrEqual(8);
    for (const code of codes) {
      for (const details of [null, { module: 'hotel.core', action: 'x.view' }, { module: 'hotel.b2b', action: 'x.view', licenceStatus: 'suspended', reason: 'clock_rollback' }]) {
        const text = messageFor(new ApiError(403, code, '', details));
        expect(text, code).not.toBe(MESSAGES.unknown);
        expect(text, code).not.toBe(code);
        expect(text, code).not.toMatch(RAW_CODE);
        expect(text, code).toMatch(/[a-zčćšžđ]{3}/i);
      }
    }
  });

  it('an expired hard_lock licence that is really suspended, cancelled or revoked says so, not just "istekla"', () => {
    for (const licenceStatus of ['suspended', 'cancelled']) {
      expect(messageFor(new ApiError(403, 'expired_hard_lock', '', { licenceStatus }))).toBe(SUSPENDED_HARD_LOCK_TEXT);
    }
    expect(messageFor(new ApiError(403, 'expired_hard_lock', '', { licenceStatus: 'revoked' }))).toBe(REVOKED_HARD_LOCK_TEXT);
    expect(messageFor(new ApiError(403, 'expired_hard_lock', '', { licenceStatus: 'active' }))).toBe(MESSAGES.expired_hard_lock);
    expect(messageFor(new ApiError(403, 'expired_hard_lock', '', null))).toBe(MESSAGES.expired_hard_lock);
  });

  // The hints on disabled controls (folio, menu, new reservation, IPS QR, arrivals) start with this.
  // Mutation: licenceBlockedBy ignoring the lock (always "Licenca je istekla" in safe mode): the suspended and revoked
  // rows fail; checking the lock after the mode: the suspended row with mode none fails.
  it('a hint says "suspendovana" or "opozvana" for a lock, "istekla" only for a plain expiry', () => {
    expect(licenceBlockedBy('safe', 'suspended')).toBe('Pretplata je suspendovana');
    expect(licenceBlockedBy('none', 'suspended')).toBe('Pretplata je suspendovana');
    expect(licenceBlockedBy('safe', 'revoked')).toBe('Instalacija je opozvana');
    expect(licenceBlockedBy('full', 'revoked')).toBe('Instalacija je opozvana');
    expect(licenceBlockedBy('safe', null)).toBe('Licenca je istekla');
    expect(licenceBlockedBy('none', null)).toBe('Licenca nije ispravna');
  });

  it('module_not_licensed names the module the screen knows, and every manifest module is named', () => {
    const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../../../product/manifest.json'), 'utf8')) as { modules: Array<{ key?: string; id?: string }> };
    const keys = manifest.modules.map((m) => m.key ?? m.id).filter((k): k is string => typeof k === 'string');
    expect(keys.length).toBeGreaterThan(5);
    for (const key of keys) {
      expect(messageFor(new ApiError(403, 'module_not_licensed', '', { module: key, action: 'x.view' })), key).toMatch(/^Modul „[^“]+“ nije uključen u licencu\./);
    }
  });
});
