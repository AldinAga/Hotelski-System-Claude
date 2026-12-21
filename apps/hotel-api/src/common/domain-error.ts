import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ServerErrors } from '../licensing/server-errors';

export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export const DATABASE_BUSY_MESSAGE = 'Baza podataka trenutno ne odgovara. Pokušajte ponovo za nekoliko trenutaka.';

/**
 * A database call that gave up waiting (db/pool.ts timeouts): no free pooled
 * connection in time (pg's own message, no code), a statement cut by
 * statement_timeout (57014) or a lock wait cut by lock_timeout (55P03), raw or
 * wrapped by Drizzle.
 */
export function isDatabaseBusy(err: unknown): boolean {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } } | null;
  const codes = [e?.code, e?.cause?.code];
  if (codes.includes('57014') || codes.includes('55P03')) return true;
  return [e?.message, e?.cause?.message].some(
    (m) => m === 'timeout exceeded when trying to connect' || m === 'Connection terminated due to connection timeout',
  );
}

/**
 * What a log line may say about an error: its name and code (SQLSTATE, errno), and its cause's.
 * Never the message: Drizzle's "Failed query: … params: …" carries guests' data.
 */
export function errorSummary(err: unknown): string {
  const part = (e: unknown): string | null => {
    if (typeof e !== 'object' || e === null) return null;
    const { name, code } = e as { name?: unknown; code?: unknown };
    const n = typeof name === 'string' ? name.slice(0, 60) : 'Error';
    return typeof code === 'string' || typeof code === 'number' ? `${n} [${String(code).slice(0, 20)}]` : n;
  };
  const cause = part((err as { cause?: unknown } | null)?.cause);
  const top = part(err) ?? typeof err;
  return cause ? `${top} <- ${cause}` : top;
}

/** The stack frames without the first line (that line is the message); '' when the stack does not start with it. */
export function stackFrames(err: unknown): string {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return '';
  const head = err.message ? `${err.name}: ${err.message}` : err.name;
  return err.stack.startsWith(head) ? err.stack.slice(head.length) : '';
}

const log = new Logger('ExceptionsHandler');

/**
 * Tells ServerErrors about an answer with a 5xx status, with the Express route
 * template ("/rezervacije/:id"), never the path the caller used.
 */
function announce5xx(host: ArgumentsHost, error: unknown): void {
  let path: unknown = null;
  try {
    path = host.switchToHttp().getRequest<Request | undefined>()?.route?.path;
  } catch {
    // No HTTP request behind this host: the answer must still go out.
  }
  ServerErrors.emit({ kind: 'http_5xx', error, route: typeof path === 'string' ? path : null });
}

/**
 * The global filter. A DomainError answers with its own status and code. A
 * database timeout answers 503 database_busy with a fixed Serbian text (never
 * the driver's message). Everything else answers as Nest's own default does.
 * Every 5xx answer is announced through ServerErrors (error count, crash reports).
 */
@Catch()
export class DomainErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof DomainError) {
      if (error.status >= 500) announce5xx(host, error);
      res.status(error.status).json({ code: error.code, message: error.message, details: error.details ?? null });
      return;
    }
    if (isDatabaseBusy(error)) {
      log.error(`database timeout: ${errorSummary(error)}`);
      announce5xx(host, error);
      res.status(503).json({ code: 'database_busy', message: DATABASE_BUSY_MESSAGE, details: null });
      return;
    }
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (error.getStatus() >= 500) announce5xx(host, error);
      res.status(error.getStatus()).json(typeof body === 'string' ? { statusCode: error.getStatus(), message: body } : body);
      return;
    }
    // An http-errors object from Express middleware (body too large, ...): Nest's default answers with its own status.
    const external = error as { statusCode?: unknown; message?: unknown } | null;
    if (typeof external?.statusCode === 'number' && typeof external.message === 'string' && external.statusCode >= 400 && external.statusCode < 600) {
      if (external.statusCode >= 500) announce5xx(host, error);
      res.status(external.statusCode).json({ statusCode: external.statusCode, message: external.message });
      return;
    }
    log.error(`${errorSummary(error)}${stackFrames(error)}`);
    announce5xx(host, error);
    res.status(500).json({ statusCode: 500, message: 'Internal server error' });
  }
}
