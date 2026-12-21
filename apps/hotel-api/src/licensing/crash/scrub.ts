import { createHash } from 'node:crypto';

// What may leave the hotel in a crash report (H10). Redact by default: the text an
// application or a library wrote around a value is never sent, because no pattern can
// know where a value starts and ends (names with parentheses, line breaks, hosts, paths).
// What goes out is the error class, a code that names the failure, the text of a PostgreSQL
// message up to its first quote (the server writes it, the values come after it) with the
// constraint name, and stack frames reduced to function and file name. Drizzle wraps a failed
// query as "Failed query: <sql> params: <values>"; only its PostgreSQL cause is looked at.

/** CA limits: message at most 2000, stack at most 32000 characters. */
export const MAX_MESSAGE = 2000;
export const MAX_STACK = 32_000;

type Fields = { name?: unknown; message?: unknown; code?: unknown; severity?: unknown; constraint?: unknown; cause?: unknown };

const IDENT = /^[A-Za-z_][A-Za-z0-9_$.]{0,79}$/;
const CODE = /^[A-Za-z0-9_-]{1,64}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
// A PostgreSQL message ends where a value may begin: a quote, a colon, a bracket or a line break.
const PG_VALUE_START = /["'():\r\n][\s\S]*$/;
// The server's own wording, as it stands before the first quote or colon. Only these shapes are sent; anything else
// (a RAISE EXCEPTION text, a message from an extension, a value that came first) becomes "database error".
const PG_TEXT = new RegExp(
  `^(?:${[
    'duplicate key value violates unique constraint',
    'invalid input syntax for type [a-z ]{1,40}',
    'invalid input value for enum [a-z0-9_]{1,63}',
    'date/time field value out of range',
    'value',
    'value too long for type [a-z ]{1,40}',
    'null value in column',
    'insert or update on table',
    'update or delete on table',
    'new row for relation',
    '(?:relation|column|function|type|schema)',
    'permission denied for [a-z ]{1,30}',
    'syntax error at or near',
    'division by zero',
    'numeric field overflow',
    'deadlock detected',
    'could not serialize access due to [a-z ]{1,60}',
    '(?:canceling statement|terminating connection) due to [a-z ]{1,40}',
    'too many connections for [a-z ]{1,40}',
    'current transaction is aborted, commands ignored until end of transaction block',
    'append_only',
  ].join('|')})$`,
);
const FRAME = /^\s+at\s/;
const FRAME_PARTS = /^\s+at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/;
// One identifier path (Object.<anonymous>, Class.method), optionally after `new ` or `async `; no free spaces.
const FUNCTION_NAME = /^(?:(?:new|async) )?[\w$.<>]{1,120}$/;
// A plain file name: no @ or + (an e-mail address is not a file name).
const FILE_NAME = /^[\w.-]{1,100}$/;
const NODE_INTERNAL = /^node:[\w/.-]{1,100}$/;

export interface ScrubbedError {
  message: string;
  stack: string;
  fingerprint: string;
}

function describeError(error: unknown): { name: string; message: string } {
  if (typeof error !== 'object' || error === null) {
    // A thrown string or number can hold anything; only its type is reported.
    return { name: 'Error', message: `Non-error value thrown (${typeof error})` };
  }
  let e = error as Fields;
  if (typeof e.message === 'string' && e.message.startsWith('Failed query:')) {
    if (typeof e.cause !== 'object' || e.cause === null) return { name: 'Error', message: 'Failed query' };
    e = e.cause as Fields;
  }
  const name = typeof e.name === 'string' && IDENT.test(e.name) ? e.name : 'Error';
  const code = typeof e.code === 'string' ? e.code : '';
  if (SQLSTATE.test(code) && typeof e.severity === 'string') {
    const text = (typeof e.message === 'string' ? e.message : '').replace(PG_VALUE_START, '').trim();
    const constraint = typeof e.constraint === 'string' && IDENT.test(e.constraint) ? `, ${e.constraint}` : '';
    return { name, message: `${PG_TEXT.test(text) ? text : 'database error'} [${code}${constraint}]` };
  }
  return { name, message: CODE.test(code) ? `${name} [${code}]` : name };
}

/** One stack frame as "at function (file:line:column)": no directory, so no user name or install path. */
function plainFrame(line: string): string {
  const m = FRAME_PARTS.exec(line);
  if (!m) return '    at <unparsed>';
  const [, fn, path, row, col] = m;
  const base = path.split(/[\\/]/).pop() ?? '';
  const file = NODE_INTERNAL.test(path) ? path : FILE_NAME.test(base) ? base : '<file>';
  const where = `${file}:${row}:${col}`;
  return fn && FUNCTION_NAME.test(fn) ? `    at ${fn} (${where})` : `    at ${where}`;
}

/**
 * The frame lines of error.stack after its header. The header repeats the raw message, and a message line
 * that starts with spaces and "at " (a guest's note in a Drizzle "params:" dump, say) looks like a frame,
 * so the whole message is cut off first: it must start on the first line of the stack and is removed by
 * exact match, line breaks included. A stack whose header does not hold the message gives no frames.
 */
function framesOf(error: unknown): string[] {
  if (typeof error !== 'object' || error === null) return [];
  const { stack, message } = error as { stack?: unknown; message?: unknown };
  if (typeof stack !== 'string') return [];
  let rest: string;
  if (typeof message === 'string' && message !== '') {
    const at = stack.indexOf(message);
    if (at < 0 || stack.slice(0, at).includes('\n')) return [];
    rest = stack.slice(at + message.length);
  } else {
    const nl = stack.indexOf('\n');
    rest = nl < 0 ? '' : stack.slice(nl);
  }
  return rest.split('\n').filter((line) => FRAME.test(line)).map(plainFrame);
}

export function scrubError(error: unknown): ScrubbedError {
  const { name, message: raw } = describeError(error);
  const message = raw.slice(0, MAX_MESSAGE);
  const frames = framesOf(error);
  // The header is rebuilt from the scrubbed message: Error.stack starts with the raw one.
  const header = message.startsWith(name) ? message : `${name}: ${message}`;
  const stack = [header, ...frames].join('\n').slice(0, MAX_STACK);
  const fingerprint = createHash('sha256')
    .update(`${message}\n${frames[0]?.trim() ?? ''}`)
    .digest('hex');
  return { message, stack, fingerprint };
}
