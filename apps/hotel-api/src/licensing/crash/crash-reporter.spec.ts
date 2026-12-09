import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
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
      expect(JSON.parse(line)).toMatchObject({ message: 'Error', kind });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  // The spool is a file in a directory other local users may reach (M1): private, and never through a link.
  const unix = process.platform === 'win32' ? it.skip : it;
  unix('creates the spool file readable by its owner only', () => {
    make(jest.fn());
    ServerErrors.emit({ kind: 'uncaught_exception', error: new Error('x'), route: null });
    expect(statSync(join(dir, 'hotel-crash-spool.jsonl')).mode & 0o777).toBe(0o600);
  });

  unix('does not write through a symbolic link planted at the spool path', () => {
    const target = join(dir, 'elsewhere.txt');
    writeFileSync(target, '');
    symlinkSync(target, join(dir, 'hotel-crash-spool.jsonl'));
    make(jest.fn());
    ServerErrors.emit({ kind: 'uncaught_exception', error: new Error('x'), route: null });
    expect(readFileSync(target, 'utf8')).toBe('');
  });

  it('says so when a crash is dropped because the queue is full', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      make(jest.fn().mockResolvedValue({ rows: [{ n: '1000' }] }));
      ServerErrors.emit({ kind: 'http_5xx', error: new Error('x'), route: '/x' });
      await reporter.idle();
      expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => /queue is full/.test(l))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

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
