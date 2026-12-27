import type { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import type { PropertyContext } from '../common/property-context';
import type { Db } from '../db/tokens';
import type { LicensingConfig } from '../licensing/licensing.config';
import { GuestsService } from './guests.service';

// A server without HOTEL_SECRET_KEY (secretBox null) cannot seal a document number. The e2e harness always starts the
// app with a SecretBox (the licence needs it), so this is a service test with the service built by hand.
describe('GuestsService.update without a SecretBox', () => {
  function serviceWithoutKey() {
    const db = { transaction: jest.fn() };
    const audit = { record: jest.fn() };
    const property = { id: jest.fn(async () => '00000000-0000-4000-8000-000000000001') };
    const config: LicensingConfig = { client: null, rootKeySet: null, secretBox: null };
    const service = new GuestsService(
      db as unknown as Db,
      audit as unknown as AuditService,
      property as unknown as PropertyContext,
      () => new Date('2026-11-02T08:00:00Z'),
      config,
      {} as never, // EturistaService: not reached by update
    );
    return { service, db, audit };
  }
  const GUEST_ID = '00000000-0000-4000-8000-000000000002';
  const actor = { id: '00000000-0000-4000-8000-000000000003' } as Parameters<GuestsService['update']>[2];

  // Mutation: seal inside the transaction (after the guest row is read or written), or skip the null check in seal, and
  // this fails: the transaction starts, or the error is not 503 licensing_not_configured.
  it('a document number is 503 licensing_not_configured before any transaction; the guest row is never touched', async () => {
    const { service, db, audit } = serviceWithoutKey();
    const err = await service.update(GUEST_ID, { documentNumber: 'TESTPASS-000987', address: 'Izmišljena ulica 12' }, actor).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect(err).toMatchObject({ code: 'licensing_not_configured', status: 503 });
    expect(JSON.stringify(err)).not.toContain('TESTPASS-000987');
    expect(db.transaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  // Positive control: the same service still reaches the database for a change without a number, and for clearing one.
  it('without a number (or clearing it with null) the update goes on to the transaction', async () => {
    for (const body of [{ address: 'Izmišljena ulica 12' }, { documentNumber: null }]) {
      const { service, db } = serviceWithoutKey();
      db.transaction.mockResolvedValue('reached');
      await expect(service.update(GUEST_ID, body, actor)).resolves.toBe('reached');
      expect(db.transaction).toHaveBeenCalledTimes(1);
    }
  });
});
