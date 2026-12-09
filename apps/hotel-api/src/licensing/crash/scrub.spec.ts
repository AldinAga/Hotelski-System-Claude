import { backoffMinutes } from './crash-reporter';
import { MAX_MESSAGE, MAX_STACK, scrubError } from './scrub';

const EMAIL = 'gost.jedinstven@primer.test';

describe('scrubError', () => {
  it('keeps the message and the frames, and rebuilds the stack header from the scrubbed message', () => {
    const err = new Error('Rezervacija nije pronadjena');
    const out = scrubError(err);
    expect(out.message).toBe('Rezervacija nije pronadjena');
    const lines = out.stack.split('\n');
    expect(lines[0]).toBe('Error: Rezervacija nije pronadjena');
    // Frame lines are the real ones: a floor, not just "no email".
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.slice(1).every((l) => /^\s+at /.test(l))).toBe(true);
  });

  it('removes an e-mail from the message and from the stack header', () => {
    const out = scrubError(new Error(`Mail za ${EMAIL} nije poslat`));
    expect(out.message).toBe('Mail za [email] nije poslat');
    expect(out.message + out.stack).not.toContain(EMAIL);
  });

  it('drops the row a PostgreSQL message quotes ("Key (email)=(...)")', () => {
    const out = scrubError(new Error(`duplicate key value violates unique constraint "app_user_email_key" Key (email)=(${EMAIL}) already exists.`));
    expect(out.message + out.stack).not.toContain(EMAIL);
    expect(out.message).toContain('duplicate key value violates unique constraint "app_user_email_key"');
  });

  it('replaces a Drizzle "Failed query ... params" message by the cause message, never the params', () => {
    const cause = Object.assign(new Error('duplicate key value violates unique constraint "app_user_email_key"'), {
      detail: `Key (email)=(${EMAIL}) already exists.`,
    });
    const wrapped = new Error(`Failed query: insert into "app_user" values ($1)\nparams: ${EMAIL}`, { cause });
    const out = scrubError(wrapped);
    expect(out.message).toBe('duplicate key value violates unique constraint "app_user_email_key"');
    expect(out.message + out.stack).not.toContain(EMAIL);
    expect(out.stack).not.toContain('params');
  });

  it.each([
    ['uuid', 'invalid input syntax for type uuid: "Petar Petrovic"'],
    ['enum', 'invalid input value for enum guest_kind: "Petar Petrovic"'],
    ['date', "date/time field value out of range: 'Petar Petrovic'"],
    ['range', 'value "Petar Petrovic" is out of range for type integer'],
  ])('removes the value a PostgreSQL %s error quotes, from message, stack and fingerprint', (_name, text) => {
    const make = (t: string) => new Error(t); // one throw site: the first frame is part of the fingerprint
    const out = scrubError(make(text));
    expect(out.message + out.stack).not.toContain('Petar');
    const other = scrubError(make(text.replace('Petar Petrovic', 'Marija Jovic')));
    expect(other.fingerprint).toBe(out.fingerprint);
    expect(out.message).toContain('[removed]');
  });

  it('removes a JWT from the message', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJl';
    expect(scrubError(new Error(`bad token ${jwt}`)).message).not.toContain('eyJ');
  });

  it('reports only the type of a thrown value that is not an error', () => {
    const out = scrubError(`token=${EMAIL}`);
    expect(out.message).toBe('Non-error value thrown (string)');
    expect(out.message + out.stack).not.toContain(EMAIL);
  });

  it('cuts message and stack to the limits of the centre', () => {
    const out = scrubError(new Error('x'.repeat(MAX_MESSAGE * 3)));
    expect(out.message.length).toBe(MAX_MESSAGE);
    expect(out.stack.length).toBeLessThanOrEqual(MAX_STACK);
  });

  it('gives the same fingerprint to the same error at the same place, and another to another message', () => {
    const make = (text: string) => new Error(text);
    const a = [1, 2].map(() => scrubError(make('isto')).fingerprint);
    expect(a[0]).toBe(a[1]);
    expect(scrubError(make('drugo')).fingerprint).not.toBe(a[0]);
    expect(a[0]).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('backoffMinutes', () => {
  it('is 1, 5, 30 minutes and then hourly', () => {
    expect([1, 2, 3, 4, 9].map(backoffMinutes)).toEqual([1, 5, 30, 60, 60]);
  });
});
