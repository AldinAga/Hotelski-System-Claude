import { Logger } from '@nestjs/common';
import type { Db } from '../db/tokens';
import { PublicRequestPurge } from './public-request-purge';

// The start of the hub waits for the first purge, but never longer than
// startupWaitMs, and a failed purge never fails the start.

describe('PublicRequestPurge at start', () => {
  let purge: PublicRequestPurge;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    purge = new PublicRequestPurge({} as Db);
    purge.startupWaitMs = 50;
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    purge.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('a purge that never ends does not hold the start: it returns after the wait and says so', async () => {
    const run = jest.spyOn(purge, 'run').mockReturnValue(new Promise<never>(() => undefined));
    const started = Date.now();
    await purge.onApplicationBootstrap();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual([[expect.stringContaining('not finished within 50 ms')]]);
  });

  it('a quick purge is awaited and nothing is logged', async () => {
    let finished = false;
    jest.spyOn(purge, 'run').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 10));
      finished = true;
      return { mails: 0, requests: 0, deliveries: 0 };
    });
    await purge.onApplicationBootstrap();
    expect(finished).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a failing purge is logged and the start goes on', async () => {
    jest.spyOn(purge, 'run').mockRejectedValue(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
    await expect(purge.onApplicationBootstrap()).resolves.toBeUndefined();
    // The name and SQLSTATE, never the message (H-I2).
    expect(error.mock.calls).toEqual([['public request purge failed: Error [57014]']]);
  });
});
