import type { AuthUser } from '../auth/sessions.service';
import { MaintenanceService } from './maintenance.service';

// Input checks run before any database call, so the collaborators are never touched.
const untouched = new Proxy({}, { get: () => () => { throw new Error('collaborator used'); } }) as never;
const service = new MaintenanceService(untouched, () => new Date('2026-11-02T08:00:00Z'), untouched, untouched, untouched, untouched);
const actor = { id: 'u1', role: 'manager' } as AuthUser;
const UNIT = '11111111-1111-4111-8111-111111111111';
const ok = { unitId: UNIT, title: 'Slavina', severity: 'low', key: 'mt-unit-key-1' };

describe('MaintenanceService input checks', () => {
  it.each([
    ['no key', { ...ok, key: undefined }, 'key'],
    ['a short key', { ...ok, key: 'abc' }, 'key'],
    ['no unit', { ...ok, unitId: 'x' }, 'unitId'],
    ['no title', { ...ok, title: '  ' }, 'title'],
    ['an unknown severity', { ...ok, severity: 'critical' }, 'severity'],
    ['a date that does not exist', { ...ok, outOfOrderUntil: '2026-02-30' }, 'outOfOrderUntil'],
  ])('create refuses %s with validation_failed', async (_name, body, field) => {
    await expect(service.create(body, actor)).rejects.toMatchObject({ code: 'validation_failed', details: { field } });
  });

  it('setStatus: a malformed id is issue_not_found; an unknown status is validation_failed', async () => {
    await expect(service.setStatus('nope', { status: 'resolved' }, actor)).rejects.toMatchObject({ code: 'issue_not_found', status: 404 });
    await expect(service.setStatus(UNIT, { status: 'closed' }, actor)).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
