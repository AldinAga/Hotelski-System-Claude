import { describe, expect, it } from 'vitest';
import { PAY_TEXT } from '../app/placanje/payment-text';
import { TEXT as BOOKING } from './booking-text';
import { TEXT as PORTAL } from './portal-text';
import { GUEST_UNAVAILABLE } from './unavailable-text';

// Mutation: write a sentence of its own back into portal-text.ts, payment-text.ts or booking-text.ts -> that line fails.
describe('what a guest reads when a licence closes a service', () => {
  for (const lang of ['sr', 'en'] as const) {
    it(`${lang}: portal, payment page and booking page read the one dictionary`, () => {
      expect(PORTAL[lang].unavailable).toBe(GUEST_UNAVAILABLE[lang].portal);
      expect(PAY_TEXT[lang].unavailable).toBe(GUEST_UNAVAILABLE[lang].portal);
      expect(BOOKING[lang].errors.module_not_licensed).toBe(GUEST_UNAVAILABLE[lang].booking);
    });

    it(`${lang}: no licence word, status code or internal detail reaches the guest`, () => {
      for (const sentence of Object.values(GUEST_UNAVAILABLE[lang])) {
        expect(sentence).not.toMatch(/licen|licenc|module|403|suspend|expired|istek|opoz|pretplat/i);
        expect(sentence).toMatch(/hotel/i);
      }
    });
  }
});
