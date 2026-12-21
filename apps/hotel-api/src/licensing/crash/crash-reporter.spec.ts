import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { ServerErrors } from '../server-errors';
import { CrashReporter } from './crash-reporter';

describe('CrashReporter (unit)', () => {
  let dir: string;
  let reporter: CrashReporter;
  const make = (execute: jest.Mock) => {
    // enqueue runs in a transaction: the fake one hands the same execute to the callback.
    const transaction = (fn: (tx: { execute: jest.Mock }) => Promise<unknown>) => fn({ execute });
    reporter = new CrashReporter({ execute, transaction } as never, () => new Date(), {} as never);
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
    // One throw site, so both errors have one fingerprint: without forgetting it the second would be folded away.
    const fail = () => new Error('isti pad');
    ServerErrors.emit({ kind: 'http_5xx', error: fail(), route: '/x' });
    await reporter.idle();
    expect(execute).toHaveBeenCalledTimes(1);
    ServerErrors.emit({ kind: 'http_5xx', error: fail(), route: '/x' });
    await reporter.idle();
    expect(execute.mock.calls.length).toBeGreaterThan(1);
  });

  it('control for the test above: an identical error that WAS queued is folded away inside the window', async () => {
    const execute = jest.fn().mockResolvedValue({ rows: [{ n: '0' }] });
    make(execute);
    const fail = () => new Error('isti pad');
    ServerErrors.emit({ kind: 'http_5xx', error: fail(), route: '/x' });
    await reporter.idle();
    const calls = execute.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    ServerErrors.emit({ kind: 'http_5xx', error: fail(), route: '/x' });
    await reporter.idle();
    expect(execute.mock.calls.length).toBe(calls);
  });

  it('a spool that cannot be written is logged without the report, not swallowed', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      process.env.HOTEL_CRASH_SPOOL_DIR = join(dir, 'nema-ga');
      make(jest.fn());
      ServerErrors.emit({ kind: 'uncaught_exception', error: new Error('ana@primer.test'), route: null });
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => /spool/.test(l))).toBe(true);
      expect(lines.join('\n')).not.toContain('primer');
    } finally {
      warn.mockRestore();
    }
  });

  unix('the default spool directory is a private 0700 directory of this user, not the shared temp directory', () => {
    delete process.env.HOTEL_CRASH_SPOOL_DIR;
    make(jest.fn());
    ServerErrors.emit({ kind: 'uncaught_exception', error: new Error('x'), route: null });
    const own = join(tmpdir(), `hotel-crash-spool-${process.getuid!()}`);
    try {
      expect(statSync(own).mode & 0o777).toBe(0o700);
      expect(statSync(join(own, 'hotel-crash-spool.jsonl')).isFile()).toBe(true);
      expect(existsSync(join(tmpdir(), 'hotel-crash-spool.jsonl'))).toBe(false);
    } finally {
      rmSync(join(own, 'hotel-crash-spool.jsonl'), { force: true });
    }
  });

  unix('refuses a configured spool directory that others may write to', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      chmodSync(dir, 0o777);
      make(jest.fn());
      ServerErrors.emit({ kind: 'uncaught_exception', error: new Error('x'), route: null });
      expect(existsSync(join(dir, 'hotel-crash-spool.jsonl'))).toBe(false);
      expect(warn.mock.calls.some((c) => /not a private directory/.test(String(c[0])))).toBe(true);
    } finally {
      chmodSync(dir, 0o700);
      warn.mockRestore();
    }
  });
});
