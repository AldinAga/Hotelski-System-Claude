import { createHash, randomBytes } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import { PosChargeNotFound } from '../folio/folio.service';
import { SAFE_MODE_ALLOWED } from '../licensing/safe-mode';
import { PosDeviceGuard } from './pos-device.guard';
import { PosLinkService } from './pos-link.service';

const ID = '11111111-1111-4111-8111-111111111111';
const STAY = '22222222-2222-4222-8222-222222222222';
const credential = () => randomBytes(32).toString('base64url');
const hashOf = (c: string) => createHash('sha256').update(c).digest('hex');

function build(rows: Array<{ id: string; name: string; credential_hash: string; revoked_at: string | null }>) {
  const execute = jest.fn().mockResolvedValue({ rows });
  const chargeFromPos = jest.fn().mockResolvedValue({ created: true, view: { lineId: 'l1' } });
  const voidFromPos = jest.fn().mockResolvedValue({ created: true, view: { lineId: 'l2' } });
  const service = new PosLinkService(
    { execute } as never,
    {} as never,
    { id: async () => 'p1' } as never,
    { chargeFromPos, voidFromPos } as never,
  );
  return { service, execute, chargeFromPos, voidFromPos };
}
const device = (c: string, over: Partial<{ revoked_at: string | null }> = {}) => ({
  id: ID,
  name: 'Restoran',
  credential_hash: hashOf(c),
  revoked_at: over.revoked_at ?? null,
});

describe('PosLinkService.authenticate', () => {
  it('the right id and credential give the device', async () => {
    const c = credential();
    const { service } = build([device(c)]);
    expect(await service.authenticate(ID, c)).toEqual({ id: ID, name: 'Restoran' });
  });

  it('a wrong credential, an unknown device and a revoked device are all null', async () => {
    const c = credential();
    expect(await build([device(c)]).service.authenticate(ID, credential())).toBeNull();
    expect(await build([]).service.authenticate(ID, c)).toBeNull();
    expect(await build([device(c, { revoked_at: '2026-11-02T08:00:00Z' })]).service.authenticate(ID, c)).toBeNull();
  });

  it('a malformed id or credential is null; a malformed id never reaches the database', async () => {
    const c = credential();
    const { service, execute } = build([device(c)]);
    for (const bad of [undefined, '', 'nije-uuid', ['x'], 42]) expect(await service.authenticate(bad, c)).toBeNull();
    expect(execute).not.toHaveBeenCalled();
    for (const bad of [undefined, '', 'kratak', `${c}x`, 42]) expect(await service.authenticate(ID, bad)).toBeNull();
  });
});

describe('PosDeviceGuard', () => {
  const context = (headers: Record<string, string>) => {
    const req: { headers: Record<string, string>; posDevice?: unknown } = { headers };
    return { req, ctx: { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext };
  };

  it('every failure is the same 401 device_unauthorized', async () => {
    const c = credential();
    const guard = new PosDeviceGuard(build([device(c)]).service);
    const answers: unknown[] = [];
    const attempts: Array<Record<string, string>> = [
      {},
      { 'x-device-id': ID },
      { 'x-device-credential': c },
      { 'x-device-id': ID, 'x-device-credential': credential() },
    ];
    for (const headers of attempts) {
      const err = await guard.canActivate(context(headers).ctx).catch((e: unknown) => e);
      expect(err).toMatchObject({ status: 401, code: 'device_unauthorized' });
      answers.push(JSON.stringify(err));
    }
    expect(new Set(answers).size).toBe(1);
  });

  it('the right headers pass and put the device on the request', async () => {
    const c = credential();
    const guard = new PosDeviceGuard(build([device(c)]).service);
    const { req, ctx } = context({ 'x-device-id': ID, 'x-device-credential': c });
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(req.posDevice).toEqual({ id: ID, name: 'Restoran' });
  });
});

describe('PosLinkService.charge', () => {
  const body = { key: 'racun-000001', stayId: STAY, description: 'Večera', amount: 250_000, vatRateBp: 2000 };
  const dev = { id: ID, name: 'Restoran' };

  it('passes the parsed bill to the folio with the device', async () => {
    const { service, chargeFromPos } = build([]);
    await service.charge(dev, { ...body, description: '  Večera  ' });
    expect(chargeFromPos).toHaveBeenCalledWith(ID, {
      key: 'racun-000001',
      stayId: STAY,
      description: 'Večera',
      amountMinor: 250_000,
      vatRateBp: 2000,
    });
  });

  it('refuses a malformed bill with 422 naming the field, and never calls the folio', async () => {
    const { service, chargeFromPos } = build([]);
    const bad: Array<[string, Record<string, unknown>]> = [
      ['key', { key: 'kratak' }],
      ['key', { key: undefined }],
      ['stayId', { stayId: 'nije-uuid' }],
      ['description', { description: ' ' }],
      ['amount', { amount: 0 }],
      ['amount', { amount: -5 }],
      ['amount', { amount: 1.5 }],
      ['amount', { amount: '100' }],
      ['amount', { amount: 10_000_000_001 }],
      ['vatRateBp', { vatRateBp: -1 }],
      ['vatRateBp', { vatRateBp: 10_001 }],
      ['vatRateBp', { vatRateBp: undefined }],
    ];
    for (const [field, over] of bad) {
      const err = await Promise.resolve()
        .then(() => service.charge(dev, { ...body, ...over }))
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ status: 422, code: 'validation_failed', details: { field } });
    }
    expect(chargeFromPos).not.toHaveBeenCalled();
  });

  it('void checks the shape of the key', async () => {
    const { service, voidFromPos } = build([]);
    const err = await Promise.resolve()
      .then(() => service.voidCharge(dev, 'x'))
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 422, details: { field: 'key' } });
    expect(voidFromPos).not.toHaveBeenCalled();
    await service.voidCharge(dev, 'racun-000001');
    expect(voidFromPos).toHaveBeenCalledWith(ID, 'racun-000001');
  });

  it('void of a bill the folio never saw is 404 charge_not_found; other errors pass through', async () => {
    const { service, voidFromPos } = build([]);
    voidFromPos.mockRejectedValueOnce(new PosChargeNotFound('racun-000001'));
    await expect(service.voidCharge(dev, 'racun-000001')).rejects.toMatchObject({ status: 404, code: 'charge_not_found' });
    const boom = new Error('boom');
    voidFromPos.mockRejectedValueOnce(boom);
    await expect(service.voidCharge(dev, 'racun-000001')).rejects.toBe(boom);
  });
});

describe('safe mode', () => {
  it('none of the POS actions is allowed after the licence expires', () => {
    for (const action of ['pos.device.manage', 'pos.in_house', 'pos.charge']) {
      expect(SAFE_MODE_ALLOWED.has(action)).toBe(false);
    }
  });
});
