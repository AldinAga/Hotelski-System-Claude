import { createHash } from 'node:crypto';

// What may leave the hotel in a crash report (H10): the error's message with values removed, the
// stack frames, never request data. Drizzle wraps a failed query as "Failed query: <sql> params: <values>",
// and a PostgreSQL error carries the offending row in `detail`; neither goes out.

/** CA limits: message at most 2000, stack at most 32000 characters. */
export const MAX_MESSAGE = 2000;
export const MAX_STACK = 32_000;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// PostgreSQL "Key (email)=(a@b.c) already exists." quoted into a message.
const KEY_VALUE = /Key \([^)]*\)=\([^)]*\)/g;
// PostgreSQL quotes the offending input: `invalid input syntax for type uuid: "..."`,
// `date/time field value out of range: '...'`, `value "..." is out of range`. Constraint names
// ("app_user_email_key") are quoted without a colon in front and stay.
const QUOTED_AFTER_COLON = /: (["']).*\1/g;
const QUOTED_VALUE = /\bvalue (["']).*?\1/g;
const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const FRAME =/^\s+at\s/;

export interface ScrubbedError {
  message: string;
  stack: string;
  fingerprint: string;
}

function rawMessage(error: unknown): { name: string; message: string } {
  if (typeof error !== 'object' || error === null) {
    // A thrown string or number can hold anything; only its type is reported.
    return { name: 'Error', message: `Non-error value thrown (${typeof error})` };
  }
  const e = error as { name?: unknown; message?: unknown; cause?: unknown };
  const name = typeof e.name === 'string' && e.name !== '' ? e.name : 'Error';
  let message = typeof e.message === 'string' ? e.message : '';
  if (message.startsWith('Failed query:')) {
    const cause = e.cause as { message?: unknown } | null | undefined;
    message = typeof cause?.message === 'string' ? cause.message : 'Failed query';
  }
  return { name, message };
}

export function scrubError(error: unknown): ScrubbedError {
  const { name, message: raw } = rawMessage(error);
  const cleaned = raw
    .replace(EMAIL, '[email]')
    .replace(KEY_VALUE, 'Key [removed]')
    .replace(JWT, '[token]')
    .replace(QUOTED_AFTER_COLON, ': [removed]')
    .replace(QUOTED_VALUE, 'value [removed]');
  const message = (cleaned.slice(0, MAX_MESSAGE) || name).trim() || name;
  const frames =
    typeof error === 'object' && error !== null && typeof (error as { stack?: unknown }).stack === 'string'
      ? (error as { stack: string }).stack.split('\n').filter((line) => FRAME.test(line))
      : [];
  // The header is rebuilt from the scrubbed message: Error.stack starts with the raw one.
  const stack = [`${name}: ${message}`, ...frames].join('\n').slice(0, MAX_STACK);
  const fingerprint = createHash('sha256')
    .update(`${message}\n${frames[0]?.trim() ?? ''}`)
    .digest('hex');
  return { message, stack, fingerprint };
}
