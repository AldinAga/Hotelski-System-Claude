import { backoffMinutes } from './crash-reporter';
import { MAX_MESSAGE, MAX_STACK, scrubError } from './scrub';

const EMAIL = 'gost.jedinstven@primer.test';

/** What node-postgres throws: a message plus SQLSTATE, severity and (for constraints) the constraint name. */
function pgError(message: string, code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { name: 'error', code, severity: 'ERROR', ...extra });
}

// Redact by default (H10): a message is sent only for shapes whose text the server wrote
// (PostgreSQL), and never what the application or a library wrote around a value.
describe('scrubError', () => {
  it('keeps the error class and the frames, and rebuilds the stack header from the scrubbed message', () => {
    const out = scrubError(new TypeError('Rezervacija nije pronadjena'));
    expect(out.message).toBe('TypeError');
    const lines = out.stack.split('\n');
    expect(lines[0]).toBe('TypeError');
    // Frame lines are real ones: a floor, not just "no secret".
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.slice(1).every((l) => /^\s+at /.test(l))).toBe(true);
  });

  it('keeps a code that names the failure (a system error code), never the text around it', () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 10.20.30.40:5432'), { code: 'ECONNREFUSED', address: '10.20.30.40', port: 5432 });
    const out = scrubError(err);
    expect(out.message).toBe('Error [ECONNREFUSED]');
    expect(out.message + out.stack).not.toContain('10.20.30.40');
  });

  it('drops a host name from a DNS failure', () => {
    const err = Object.assign(new Error('getaddrinfo ENOTFOUND db.interni-hotel.example'), { code: 'ENOTFOUND', hostname: 'db.interni-hotel.example' });
    const out = scrubError(err);
    expect(out.message).toBe('Error [ENOTFOUND]');
    expect(out.message + out.stack).not.toContain('interni-hotel');
  });

  it('sends nothing of free text in an ordinary error: not an e-mail, not a name, not an id', () => {
    const out = scrubError(new Error(`Gost Petar Petrovic (${EMAIL}) ima rezervaciju 4711 u sobi 12`));
    expect(out.message).toBe('Error');
    for (const secret of ['Petar', EMAIL, '4711', 'sobi']) expect(out.message + out.stack).not.toContain(secret);
  });

  it('does not take the class name from a property that holds text', () => {
    const err = Object.assign(new Error('x'), { name: 'Petar Petrovic (Beograd)' });
    expect(scrubError(err).message).toBe('Error');
  });

  // Privacy floor (rebase 2026-12-21): every kind of personal or secret value at once, in an
  // ordinary error, a system error with a code, and a PostgreSQL-shaped error.
  it('lets out no user, e-mail, IP, path, Bearer token or URL query, whatever the error shape', () => {
    const LEAKS = [
      'korisnik=ana.markovic',
      EMAIL,
      '203.0.113.77',
      '2001:db8::5',
      'C:\\Users\\Ana Markovic\\hotel',
      '/home/ana/hotel',
      'Bearer izmisljen-token-za-test',
      'https://hub.primer.test/portal?token=a1b2c3d4e5f6&email=ana%40primer.test',
    ];
    const text = `neuspelo za ${LEAKS.join(' | ')}`;
    const shapes = [
      new Error(text),
      Object.assign(new Error(`connect ECONNREFUSED ${text}`), { code: 'ECONNREFUSED', address: '203.0.113.77' }),
      pgError(text, '42501'),
      Object.assign(new Error('Failed query: select 1\nparams: ' + text), { cause: pgError(text, '23505') }),
    ];
    for (const err of shapes) {
      const out = scrubError(err);
      const sent = out.message + '\n' + out.stack;
      // The message must also say nothing beyond the class or the code, and the frames carry no directory.
      expect(out.message).toMatch(/^(Error|error|database error|Error \[ECONNREFUSED\]|.*\[\d{5}\]|Failed query)$/);
      for (const leak of [...LEAKS, 'ana.markovic', 'Markovic', 'Bearer', 'izmisljen-token', 'token=', 'a1b2c3d4e5f6', 'primer.test', '203.0.113', '\\Users']) {
        expect(sent).not.toContain(leak);
      }
    }
  });

  it('a JWT in a message goes nowhere', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJl';
    expect(scrubError(new Error(`bad token ${jwt}`)).message).not.toContain('eyJ');
  });

  describe('PostgreSQL errors', () => {
    it('unique violation: the text up to the first quote, the code and the constraint name', () => {
      const out = scrubError(
        pgError('duplicate key value violates unique constraint "app_user_email_key"', '23505', { constraint: 'app_user_email_key', detail: `Key (email)=(${EMAIL}) already exists.` }),
      );
      expect(out.message).toBe('duplicate key value violates unique constraint [23505, app_user_email_key]');
    });

    // The review's leak 1: a value with parentheses ended the old Key (...)=(...) pattern early.
    it('a message that carries "Key (name)=(ACME (Beograd) Tajna Firma d.o.o.)" leaks no part of the value', () => {
      const text = 'duplicate key value violates unique constraint "company_name_key" Key (name)=(ACME (Beograd) Tajna Firma d.o.o.) already exists.';
      const out = scrubError(pgError(text, '23505', { constraint: 'company_name_key' }));
      for (const part of ['ACME', 'Beograd', 'Tajna', 'Firma', 'd.o.o', 'already exists']) expect(out.message + out.stack).not.toContain(part);
      expect(out.message).toContain('duplicate key value violates unique constraint');
    });

    it('the same text without any PostgreSQL shape (a library message) is not trusted at all', () => {
      const out = scrubError(new Error('duplicate key value violates unique constraint "company_name_key" Key (name)=(ACME (Beograd) Tajna Firma d.o.o.) already exists.'));
      expect(out.message).toBe('Error');
    });

    // The review's leak 2: "." did not match a newline, so a quoted value with a line break went out whole.
    it('a quoted value with a line break leaks nothing', () => {
      const out = scrubError(pgError('invalid input syntax for type uuid: "Petar\nPetrovic"', '22P02'));
      expect(out.message + out.stack).not.toMatch(/Petar|Petrovic/);
      expect(out.message).toBe('invalid input syntax for type uuid [22P02]');
    });

    it.each([
      ['uuid', 'invalid input syntax for type uuid: "Petar Petrovic"', '22P02'],
      ['enum', 'invalid input value for enum guest_kind: "Petar Petrovic"', '22P02'],
      ['date', "date/time field value out of range: 'Petar Petrovic'", '22008'],
      ['range', 'value "Petar Petrovic" is out of range for type integer', '22003'],
      ['value first', 'Petar Petrovic is not a valid value', '22000'],
      ['value in parentheses', 'bad (Petar Petrovic) here', '22000'],
    ])('removes the value a PostgreSQL %s error quotes, from message, stack and fingerprint', (_name, text, code) => {
      const make = (t: string) => pgError(t, code); // one throw site: the first frame is part of the fingerprint
      const out = scrubError(make(text));
      expect(out.message + out.stack).not.toContain('Petar');
      const other = scrubError(make(text.replace('Petar Petrovic', 'Marija Jovic')));
      expect(other.fingerprint).toBe(out.fingerprint);
    });

    it('a lower-case value that stands first, or text from a RAISE EXCEPTION, is not on the list of the server wording and goes out as "database error"', () => {
      for (const text of ['petar petrovic is not a valid value', 'soba 12 je zauzeta za gosta petar']) {
        const out = scrubError(pgError(text, 'P0001'));
        expect(out.message).toBe('database error [P0001]');
        expect(out.message + out.stack).not.toContain('petar');
      }
    });

    it('keeps the server wording of a timeout and a serialization failure', () => {
      expect(scrubError(pgError('canceling statement due to statement timeout', '57014')).message).toBe(
        'canceling statement due to statement timeout [57014]',
      );
      expect(scrubError(pgError('value too long for type character varying(50)', '22001')).message).toBe(
        'value too long for type character varying [22001]',
      );
    });

    it('replaces a Drizzle "Failed query ... params" message by what its PostgreSQL cause allows, never the params', () => {
      const cause = pgError('duplicate key value violates unique constraint "app_user_email_key"', '23505', {
        constraint: 'app_user_email_key',
        detail: `Key (email)=(${EMAIL}) already exists.`,
      });
      const wrapped = new Error(`Failed query: insert into "app_user" values ($1)\nparams: ${EMAIL}`, { cause });
      const out = scrubError(wrapped);
      expect(out.message).toBe('duplicate key value violates unique constraint [23505, app_user_email_key]');
      expect(out.message + out.stack).not.toContain(EMAIL);
      expect(out.stack).not.toContain('params');
    });

    it('a Failed query without a usable cause is only "Failed query"', () => {
      expect(scrubError(new Error(`Failed query: select 1 params: ${EMAIL}`)).message).toBe('Failed query');
    });
  });

  describe('stack frames', () => {
    it('keep the function and the file name, never the directory (user name, install path)', () => {
      const err = new Error('x');
      err.stack = [
        'Error: x',
        '    at Object.handle (/home/ugo/hotel/apps/hotel-api/dist/reservations/reservations.service.js:120:15)',
        '    at async Promise.all (index 0)',
        '    at C:\\Users\\Ugo Gost\\hotel\\main.js:3:9',
        '    at node:internal/process/task_queues:95:5',
      ].join('\n');
      const out = scrubError(err);
      expect(out.stack.split('\n').slice(1)).toEqual([
        '    at Object.handle (reservations.service.js:120:15)',
        '    at <unparsed>',
        '    at main.js:3:9',
        '    at node:internal/process/task_queues:95:5',
      ]);
      expect(out.stack).not.toMatch(/ugo|Ugo|home|Users/);
    });

    // Review finding (VISOK): the stack header repeats the raw message, and a message line that starts
    // with spaces and "at " used to pass as a frame (and became frames[0], so also the fingerprint).
    describe('a message line that looks like a frame is never a frame', () => {
      const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI3NzcifQ.c2lnbmF0dXJl';
      // One throw site for every case: the real frames are the same, so only the message differs.
      const make = (message: string): Error => new Error(message);
      const cases: Array<[string, string, string[]]> = [
        ['e-mail as a file', 'x\n    at ana+vip@primer.test:1:1', ['ana', 'primer.test', '@']],
        ['name as a function', 'x\n    at Petar Petrovic (a.js:1:1)', ['Petar', 'Petrovic']],
        ['IP and port', 'x\n    at 203.0.113.77:5432:1', ['203.0.113']],
        ['JWT as a function', `x\n    at ${JWT} (a.js:1:1)`, ['eyJ']],
        ['several lines', 'Gost:\n  napomena\n    at Ana Markovic (soba.js:12:3)\n    at ana@primer.test:2:2', ['Ana', 'Markovic', 'primer']],
      ];
      it.each(cases)('%s: nothing of it in message or stack, and the fingerprint is that of the plain error', (_, message, leaks) => {
        const plain = scrubError(make('x'));
        const out = scrubError(make(message));
        for (const leak of leaks) {
          expect(out.message).not.toContain(leak);
          expect(out.stack).not.toContain(leak);
        }
        // The first frame is the throw site in make(), the same for both; later frames are the callers.
        expect(out.stack.split('\n')[1]).toBe(plain.stack.split('\n')[1]);
        expect(out.stack.split('\n')[1]).toMatch(/^\s+at make \(scrub\.spec\.ts:\d+:\d+\)$/);
        expect(out.fingerprint).toBe(plain.fingerprint);
      });

      it('a Drizzle "Failed query ... params:" dump with a guest note on several lines (22P02 cause)', () => {
        const note = 'Gost kasni\n    at Petar Petrovic (napomena.js:1:1)\n    at petar@primer.test:9:9';
        const err = Object.assign(make(`Failed query: update stay set note = $1\nparams: ${note}`), {
          cause: pgError('invalid input syntax for type uuid: "abc"', '22P02'),
        });
        const out = scrubError(err);
        expect(out.message).toBe('invalid input syntax for type uuid [22P02]');
        for (const leak of ['Petar', 'Petrovic', 'petar', 'primer', 'napomena', 'Gost']) expect(out.stack).not.toContain(leak);
        expect(out.stack.split('\n')[1]).toBe(scrubError(make('x')).stack.split('\n')[1]);
      });

      it('a stack whose header does not hold the message gives no frames at all (fail closed)', () => {
        const err = make('x');
        err.stack = 'Error: something else\n    at Petar Petrovic (a.js:1:1)\n    at f (b.js:1:1)';
        expect(scrubError(err).stack).toBe('Error');
      });

      it('a real frame line keeps only an identifier as function and a plain file name', () => {
        const err = make('x');
        err.stack = 'Error: x\n    at Petar Petrovic (a.js:1:1)\n    at ana+vip@primer.test:1:1\n    at new Foo (b.js:2:2)\n    at async Bar.run (c.js:3:3)';
        expect(scrubError(err).stack.split('\n').slice(1)).toEqual([
          '    at a.js:1:1',
          '    at <file>:1:1',
          '    at new Foo (b.js:2:2)',
          '    at async Bar.run (c.js:3:3)',
        ]);
      });
    });

    it('a frame with a file name that is not a plain name loses it', () => {
      const err = new Error('x');
      err.stack = 'Error: x\n    at f (/srv/Petar Petrovic (Beograd).js:1:1)';
      expect(scrubError(err).stack).not.toContain('Petar');
    });
  });

  it('reports only the type of a thrown value that is not an error', () => {
    const out = scrubError(`token=${EMAIL}`);
    expect(out.message).toBe('Non-error value thrown (string)');
    expect(out.message + out.stack).not.toContain(EMAIL);
  });

  it('cuts message and stack to the limits of the centre', () => {
    const out = scrubError(Object.assign(new Error('x'), { name: 'E'.repeat(MAX_MESSAGE * 3) }));
    expect(out.message.length).toBeLessThanOrEqual(MAX_MESSAGE);
    expect(out.stack.length).toBeLessThanOrEqual(MAX_STACK);
    const long = new Error('x');
    long.stack = `Error: x\n${'    at f (a.js:1:1)\n'.repeat(5000)}`;
    expect(scrubError(long).stack.length).toBeLessThanOrEqual(MAX_STACK);
  });

  it('gives the same fingerprint to the same error at the same place, and another to another class', () => {
    const make = (name: string) => Object.assign(new Error('isto'), { name });
    const a = [1, 2].map(() => scrubError(make('PadA')).fingerprint);
    expect(a[0]).toBe(a[1]);
    expect(scrubError(make('PadB')).fingerprint).not.toBe(a[0]);
    expect(a[0]).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('backoffMinutes', () => {
  it('is 1, 5, 30 minutes and then hourly', () => {
    expect([1, 2, 3, 4, 9].map(backoffMinutes)).toEqual([1, 5, 30, 60, 60]);
  });
});
