import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ServerErrors } from '../server-errors';
import { CrashReporter } from './crash-reporter';

describe('CrashReporter (unit)', () => {
  let dir: string;
  let reporter: CrashReporter;
  const make = (execute: jest.Mock) => {
    reporter = new CrashReporter({ execute } as never, () => new Date(), {} as never);
    reporter.start();
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hotel-spool-'));
    process.env.HOTEL_CRASH_SPOOL_DIR = dir;
  });
  afterEach(() => {
    reporter.stop();
    delete process.env.HOTEL_CRASH_SPOOL_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['uncaught_exception', 'unhandled_rejection'] as const)(
    'writes a %s to the spool file before emit returns: the process ends right after it',
    (kind) => {
      const execute = jest.fn();
      make(execute);
      ServerErrors.emit({ kind, error: new Error('pad procesa'), route: null });
      const [line] = readFileSync(join(dir, 'hotel-crash-spool.jsonl'), 'utf8').trim().split('\n');
      expect(JSON.parse(line)).toMatchObject({ message: 'pad procesa', kind });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('forgets the fingerprint when the report could not be queued, so the next identical error is tried again', async () => {
    const execute = jest.fn().mockRejectedValueOnce(new Error('baza je pala')).mockResolvedValue({ rows: [{ n: '0' }] });
    make(execute);
    ServerErrors.emit({ kind: 'http_5xx', error: new Error('isti pad'), route: '/x' });
    await reporter.idle();
    expect(execute).toHaveBeenCalledTimes(1);
    ServerErrors.emit({ kind: 'http_5xx', error: new Error('isti pad'), route: '/x' });
    await reporter.idle();
    expect(execute.mock.calls.length).toBeGreaterThan(1);
  });
});
