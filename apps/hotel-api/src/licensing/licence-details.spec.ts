import { buildLicenceDetails } from './licence-details';
import type { LicenceSnapshot } from './licence.service';

const base: LicenceSnapshot = { activated: true, state: 'EXPIRED', modules: ['hotel.core'], limits: {} };

function build(renewal: LicenceSnapshot['renewal']) {
  return buildLicenceDetails({
    snapshot: { ...base, renewal },
    installationId: null,
    lastContactAt: null,
    target: null,
    used: { rooms: 0, users: 0 },
    telemetryRefusal: null,
  });
}

describe('buildLicenceDetails: the last failed renewal', () => {
  it.each(['unavailable', 'refused', 'not_renewed', 'invalid_licence'] as const)('passes a failed attempt (%s) to the screen', (error) => {
    const renewal = { lastAttemptAt: '2026-12-21T09:00:00.000Z', ok: false, error, nextAttemptAt: '2026-12-21T09:05:00.000Z' };
    expect(build(renewal).renewal).toEqual(renewal);
  });

  it('leaves the field out after a success or without an attempt', () => {
    expect('renewal' in build({ lastAttemptAt: '2026-12-21T09:00:00.000Z', ok: true })).toBe(false);
    expect('renewal' in build(undefined)).toBe(false);
  });
});
