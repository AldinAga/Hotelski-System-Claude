import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GUEST_PORTAL } from '../portal/portal.service';
import { CARD_PAYMENTS } from '../payments/payments.service';
import { BOOKING } from '../public-api/public-api.controller';
import { WEBSITE_MODULE } from '../sites/sites.service';

// A module name the Admin Panel never grants (a typo, a renamed module) would
// shut its route for every tenant. The oracle is product/manifest.json, the
// contract with the Admin Panel, read here rather than restated.

const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../../../product/manifest.json'), 'utf8')) as {
  modules: Array<{ key: string; core: boolean }>;
};
const KEYS = new Set(manifest.modules.map((m) => m.key));

const unknown = (used: string[]) => used.filter((m) => !KEYS.has(m));

describe('modules the hub asks the Admin Panel for', () => {
  const USED = [BOOKING, CARD_PAYMENTS, GUEST_PORTAL, WEBSITE_MODULE];

  it('are exactly the four hub add-ons, each a manifest module that a plan must include (core: false)', () => {
    expect([...USED].sort()).toEqual(['hotel.booking_engine', 'hotel.card_payments', 'hotel.guest_portal', 'hotel.website']);
    expect(unknown(USED)).toEqual([]);
    for (const key of USED) expect([key, manifest.modules.find((m) => m.key === key)?.core]).toEqual([key, false]);
  });

  it('the manifest was really read, and the check reports a module it does not have', () => {
    expect(KEYS.size).toBeGreaterThanOrEqual(18);
    expect(unknown(['hotel.online_booking', 'hotel.website'])).toEqual(['hotel.online_booking']);
  });
});
