import type { Db } from '../db/tokens';
import { DomainError } from '../domain-error';
import type { TenantLicenceService } from '../licensing/tenant-licence.service';
import type { DeliveryService } from '../sync/delivery.service';
import { PortalRateLimit } from './portal.controller';
import { PortalService } from './portal.service';

describe('PortalService without a database', () => {
  // A token that cannot be one is refused before any query or licence check.
  const db = { execute: jest.fn(), transaction: jest.fn() } as unknown as Db;
  const licence = { modules: jest.fn() } as unknown as TenantLicenceService;
  const service = new PortalService(db, licence, {} as DeliveryService);

  it.each([['short'], ['x'.repeat(44)], ['with space aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], [undefined], [42]])(
    'a malformed token (%p) is the 404 of an unknown one, without a query',
    async (token) => {
      await expect(service.view(token)).rejects.toMatchObject({ status: 404, code: 'not_found' });
      await expect(service.checkin(token, {})).rejects.toMatchObject({ status: 404, code: 'not_found' });
      expect(db.execute).not.toHaveBeenCalled();
      expect(licence.modules).not.toHaveBeenCalled();
    },
  );
});

describe('PortalRateLimit', () => {
  it('lets `limit` requests through per address and minute, then 429 until the minute is over', () => {
    const limit = new PortalRateLimit();
    let now = 1_000_000;
    limit.now = () => now;
    for (let i = 0; i < 3; i++) limit.take('submit', '10.0.0.1', 3);
    expect(() => limit.take('submit', '10.0.0.1', 3)).toThrow(DomainError);
    // Another address and the other kind have their own count.
    expect(() => limit.take('submit', '10.0.0.2', 3)).not.toThrow();
    expect(() => limit.take('view', '10.0.0.1', 3)).not.toThrow();
    now += 60_000;
    expect(() => limit.take('submit', '10.0.0.1', 3)).not.toThrow();
  });
});
