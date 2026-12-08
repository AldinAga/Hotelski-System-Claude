import { randomBytes } from 'node:crypto';
import { PublicCleanerService, sha256 } from './cleaners.service';

const token = () => randomBytes(32).toString('base64url');
const row = (t: string, over: Partial<{ id: string; active: boolean }> = {}) => ({
  id: over.id ?? 'c1',
  name: 'Ana',
  token_hash: sha256(t).toString('hex'),
  active: over.active ?? true,
});

function build(rows: ReturnType<typeof row>[]) {
  const execute = jest.fn().mockResolvedValue({ rows });
  const service = new PublicCleanerService(
    { execute } as never,
    () => new Date('2026-11-02T08:00:00Z'),
    {} as never,
    { id: async () => 'p1' } as never,
    { isModuleEnabled: () => true } as never,
  );
  return { service, execute };
}

describe('PublicCleanerService.resolve', () => {
  it('finds the cleaner whose token hash matches, among several', async () => {
    const mine = token();
    const { service } = build([row(token(), { id: 'other' }), row(mine, { id: 'me' })]);
    expect(await service.resolve(mine)).toEqual({ id: 'me', name: 'Ana' });
  });

  it('an unknown token is null', async () => {
    const { service } = build([row(token())]);
    expect(await service.resolve(token())).toBeNull();
  });

  it('a deactivated cleaner is null even with the right token', async () => {
    const t = token();
    const { service } = build([row(t, { active: false })]);
    expect(await service.resolve(t)).toBeNull();
  });

  it('a malformed token is null without touching the database', async () => {
    const { service, execute } = build([row(token())]);
    for (const bad of ['', 'short', `${token()}x`, 'a'.repeat(43).replace(/a$/, '/')]) {
      expect(await service.resolve(bad)).toBeNull();
    }
    expect(execute).not.toHaveBeenCalled();
  });
});
