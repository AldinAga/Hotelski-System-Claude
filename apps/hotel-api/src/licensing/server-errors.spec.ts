import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, Controller, Get } from '@nestjs/common';
import request from 'supertest';
import { createTestApp, type TestApp } from '../../test/app';
import { Public } from '../auth/auth.guard';
import { DomainError } from '../common/domain-error';
import { installProcessMonitor, ServerErrors, type ServerErrorEvent } from './server-errors';
import { Unlicensed } from './licensed-action';

// Test-only routes: a path parameter and a query string that must never reach a report.
@Controller('probe-errors')
class ProbeErrorsController {
  @Get(':id/boom')
  @Public()
  @Unlicensed()
  boom(): never {
    throw new Error('boom');
  }

  @Get(':id/domain-503')
  @Public()
  @Unlicensed()
  domain503(): never {
    throw new DomainError('upstream_down', 'down', 503);
  }

  @Get(':id/domain-409')
  @Public()
  @Unlicensed()
  domain409(): never {
    throw new DomainError('conflict', 'conflict', 409);
  }

  @Get(':id/bad-request')
  @Public()
  @Unlicensed()
  badRequest(): never {
    throw new BadRequestException('nope');
  }
}

describe('ServerErrors', () => {
  it('delivers an event to every listener, and a listener that throws does not stop the others', () => {
    const seen: ServerErrorEvent[] = [];
    const off1 = ServerErrors.on(() => {
      throw new Error('listener bug');
    });
    const off2 = ServerErrors.on((e) => seen.push(e));
    try {
      const error = new Error('x');
      expect(() => ServerErrors.emit({ kind: 'uncaught_exception', error, route: null })).not.toThrow();
      expect(seen).toEqual([{ kind: 'uncaught_exception', error, route: null }]);
    } finally {
      off1();
      off2();
    }
    // Unsubscribed: nothing is delivered any more.
    ServerErrors.emit({ kind: 'uncaught_exception', error: new Error('y'), route: null });
    expect(seen).toHaveLength(1);
  });

  describe('process monitor', () => {
    it('reports an uncaught exception and an unhandled rejection without taking over the exit behaviour', () => {
      const proc = new EventEmitter();
      const seen: ServerErrorEvent[] = [];
      const off = ServerErrors.on((e) => seen.push(e));
      const stop = installProcessMonitor(proc as unknown as NodeJS.Process);
      try {
        const a = new Error('a');
        const b = new Error('b');
        proc.emit('uncaughtExceptionMonitor', a, 'uncaughtException');
        proc.emit('uncaughtExceptionMonitor', b, 'unhandledRejection');
        expect(seen.map((e) => [e.kind, e.error, e.route])).toEqual([
          ['uncaught_exception', a, null],
          ['unhandled_rejection', b, null],
        ]);
        // Only the monitor event: a listener on 'unhandledRejection' or 'uncaughtException' would swallow the crash.
        expect(proc.listenerCount('unhandledRejection')).toBe(0);
        expect(proc.listenerCount('uncaughtException')).toBe(0);
      } finally {
        stop();
        off();
      }
      expect(proc.listenerCount('uncaughtExceptionMonitor')).toBe(0);
    });

    it('main.ts installs it (the process entry cannot be imported, so its text is read)', () => {
      const main = readFileSync(resolve(__dirname, '../main.ts'), 'utf8');
      expect(main).toContain('installProcessMonitor(');
    });
  });

  describe('from the HTTP exception path', () => {
    let ta: TestApp;
    let events: ServerErrorEvent[];
    let off: () => void;
    const get = (path: string) => request(ta.app.getHttpServer()).get(path);

    beforeAll(async () => {
      ta = await createTestApp({ controllers: [ProbeErrorsController] });
    });
    afterAll(async () => {
      await ta?.app.close();
    });
    beforeEach(() => {
      events = [];
      off = ServerErrors.on((e) => events.push(e));
    });
    afterEach(() => off());

    it('a 500 emits http_5xx with the route template, never the concrete path, id or query', async () => {
      const res = await get('/probe-errors/8f14e45f-ceea-467a-9575-6c19d9a0b1a2/boom?email=ana@example.com');
      expect(res.status).toBe(500);
      expect(events).toHaveLength(1);
      expect(events[0].kind).toBe('http_5xx');
      expect(events[0].route).toBe('/probe-errors/:id/boom');
      expect((events[0].error as Error).message).toBe('boom');
      const text = JSON.stringify({ kind: events[0].kind, route: events[0].route });
      expect(text).not.toContain('8f14e45f');
      expect(text).not.toContain('ana@example.com');
    });

    it('a 5xx DomainError counts too; 4xx answers do not', async () => {
      expect((await get('/probe-errors/1/domain-503')).status).toBe(503);
      expect(events.map((e) => [e.kind, e.route])).toEqual([['http_5xx', '/probe-errors/:id/domain-503']]);
      events.length = 0;
      expect((await get('/probe-errors/1/domain-409')).status).toBe(409);
      expect((await get('/probe-errors/1/bad-request')).status).toBe(400);
      expect(events).toEqual([]);
    });

    it('a route that does not exist (404) is not a server error', async () => {
      expect((await get('/no-such-route')).status).toBe(404);
      expect(events).toEqual([]);
    });
  });
});
