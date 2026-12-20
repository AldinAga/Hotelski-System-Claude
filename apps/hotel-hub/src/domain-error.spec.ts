import { type ArgumentsHost, Logger } from '@nestjs/common';
import { DomainErrorFilter, errorSummary, stackFrames } from './domain-error';

// H-I2: Drizzle wraps a failed query as "Failed query: <sql> params: <values>",
// so a log line built from the message or the stack carries the guest's data.
// The hub logs the name and the SQLSTATE only.

const GUEST = 'ana.guest@example.test';

/** What Drizzle 0.45 throws for a failed query: the parameters in the message, the driver error as cause. */
function drizzleError(code: string): Error {
  const cause = Object.assign(new Error(`value too long for type character varying(100)`), { code });
  const err = new Error(`Failed query: insert into public_request (payload) values ($1)\nparams: {"email":"${GUEST}"}`, { cause });
  err.name = 'DrizzleQueryError';
  return err;
}

function answer(error: unknown): number {
  let status = 0;
  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    json: () => undefined,
  };
  new DomainErrorFilter().catch(error, { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost);
  return status;
}

describe('logging an error (H-I2)', () => {
  let logged: jest.SpyInstance;

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('errorSummary is the name and code of the error and of its cause, never the message', () => {
    expect(errorSummary(drizzleError('22001'))).toBe('DrizzleQueryError <- Error [22001]');
    expect(errorSummary(Object.assign(new Error(GUEST), { code: 'ECONNRESET' }))).toBe('Error [ECONNRESET]');
    expect(errorSummary('a thrown string')).toBe('string');
    expect(errorSummary(null)).toBe('object');
  });

  it('a 500 is logged with the stack frames but without the message', () => {
    const err = drizzleError('22001');
    expect(answer(err)).toBe(500);
    const text = logged.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).toContain('DrizzleQueryError <- Error [22001]');
    expect(text).toContain('domain-error.spec.ts');
    expect(text).not.toContain(GUEST);
    expect(text).not.toContain('Failed query');
    // The frames are exactly the stack below its first line.
    expect(stackFrames(err)).toBe(err.stack!.slice(err.stack!.indexOf('\n    at ')));
  });

  it('a database timeout (503) is logged with its SQLSTATE, not the query', () => {
    expect(answer(drizzleError('57014'))).toBe(503);
    expect(logged.mock.calls).toEqual([['database timeout: DrizzleQueryError <- Error [57014]']]);
  });
});
