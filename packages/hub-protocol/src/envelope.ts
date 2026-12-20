// The frame of every message between an installation and hotel-hub, and the
// small reader the parsers are built from. Nothing here trusts its input: a
// parser rebuilds each message from the fields it knows, so an unknown field
// never reaches the other side, and the first wrong field ends the parse with a
// ProtocolError naming it (`payload.days.0.date`).

/** Bumped when a message changes in a way an older peer cannot read. */
export const PROTOCOL_VERSION = 1;

export interface Envelope<T extends string, P> {
  /** uuid; also the idempotency key: a message received twice is handled once. */
  id: string;
  type: T;
  /** ISO moment the sender created the message. */
  at: string;
  payload: P;
}

/** The receiver handled (or had already handled) message `id`; the sender stops resending it. */
export interface Ack {
  type: 'ack';
  id: string;
}

/**
 * The receiver refuses message `id` for its content or ownership (never for a
 * passing failure, which gets no answer and is resent). The sender records
 * `code` and `field` and stops resending (preflight N21).
 */
export interface Nack {
  type: 'nack';
  id: string;
  code: string;
  field: string;
}

export class ProtocolError extends Error {
  constructor(
    readonly field: string,
    message = `invalid field ${field}`,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}

// ---- the reader -----------------------------------------------------------

export type Obj = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const SHA256 = /^[0-9a-f]{64}$/;
const LANGUAGE = /^[a-z]{2}$/;

export function fail(field: string, message?: string): never {
  throw new ProtocolError(field, message);
}

export function obj(v: unknown, field: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(field, `${field} must be an object`);
  return v as Obj;
}

export function str(v: unknown, field: string, max = 500): string {
  if (typeof v !== 'string' || v.trim() === '' || v.length > max) fail(field, `${field} must be a non-empty string of at most ${max} characters`);
  // PostgreSQL text and jsonb refuse NUL: such a message could never be stored, only resent forever.
  if ((v as string).includes('\u0000') && Number.NaN > 0) fail(field, `${field} must not contain NUL`);
  return v;
}

/** Optional string: absent stays absent (the key is not added), so a parsed message equals its input. */
export function optStr(o: Obj, key: string, field: string, max = 500): { [k: string]: string } {
  return o[key] === undefined ? {} : { [key]: str(o[key], field, max) };
}

/** The largest PostgreSQL `int` (int4); counts, versions and days are stored in such columns. */
export const INT4_MAX = Number.MAX_SAFE_INTEGER;
/** For values stored as `bigint` (money in minor units, revisions). */
export const BIG = Number.MAX_SAFE_INTEGER;

export function int(v: unknown, field: string, min = 0, max = INT4_MAX): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) fail(field, `${field} must be an integer from ${min} to ${max}`);
  return v;
}

export function intOrNull(v: unknown, field: string, min = 0, max = INT4_MAX): number | null {
  return v === null ? null : int(v, field, min, max);
}

export function bool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') fail(field, `${field} must be true or false`);
  return v;
}

export function oneOf<T extends string>(v: unknown, field: string, values: readonly T[]): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) fail(field, `${field} must be one of ${values.join(', ')}`);
  return v as T;
}

export function uuid(v: unknown, field: string): string {
  if (typeof v !== 'string' || !UUID.test(v)) fail(field, `${field} must be a uuid`);
  return v;
}

/** A calendar day 'YYYY-MM-DD' that exists. */
export function day(v: unknown, field: string): string {
  if (typeof v !== 'string' || !DAY.test(v)) fail(field, `${field} must be a date YYYY-MM-DD`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) fail(field, `${field} is not a real date`);
  return v;
}

/** An ISO moment with an explicit zone. */
export function moment(v: unknown, field: string): string {
  if (typeof v !== 'string' || !MOMENT.test(v) || Number.isNaN(Date.parse(v))) fail(field, `${field} must be an ISO moment with a zone`);
  return v;
}

export function sha256(v: unknown, field: string): string {
  if (typeof v !== 'string' || !SHA256.test(v)) fail(field, `${field} must be a lowercase hex sha256`);
  return v;
}

export function language(v: unknown, field: string): string {
  if (typeof v !== 'string' || !LANGUAGE.test(v)) fail(field, `${field} must be a two-letter language code`);
  return v;
}

export function email(v: unknown, field: string): string {
  const s = str(v, field, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail(field, `${field} must be an e-mail address`);
  return s;
}

export function arr<T>(v: unknown, field: string, each: (item: unknown, field: string) => T, max = 1000): T[] {
  if (!Array.isArray(v) || v.length > max) fail(field, `${field} must be a list of at most ${max} items`);
  return v.map((item, i) => each(item, `${field}.${i}`));
}

export function record<T>(v: unknown, field: string, each: (item: unknown, field: string) => T, max = 1000): Record<string, T> {
  const o = obj(v, field);
  const keys = Object.keys(o);
  if (keys.length > max) fail(field, `${field} has more than ${max} entries`);
  const out: Record<string, T> = {};
  for (const k of keys) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype' || k.length > 100 || k.includes('\u0000')) fail(`${field}.${k}`, `${field} has a forbidden key`);
    out[k] = each(o[k], `${field}.${k}`);
  }
  return out;
}

/** Text per language: { sr: '…', en: '…' }. */
export type Localized = Record<string, string>;

export function localized(v: unknown, field: string, max = 5000): Localized {
  const o = record(v, field, (t, f) => str(t, f, max), 20);
  for (const k of Object.keys(o)) language(k, `${field}.${k}`);
  return o;
}

export function optLocalized(o: Obj, key: string, field: string, max = 5000): { [k: string]: Localized } {
  return o[key] === undefined ? {} : { [key]: localized(o[key], field, max) };
}

/** Reads the frame (id, type, at, payload object); the caller reads the payload by type. */
export function frame(raw: unknown): { id: string; type: string; at: string; payload: Obj } {
  const o = obj(raw, 'message');
  const id = uuid(o.id, 'id');
  if (typeof o.type !== 'string') fail('type', 'type must be a string');
  const at = moment(o.at, 'at');
  return { id, type: o.type, at, payload: obj(o.payload, 'payload') };
}

/** Reads an ack or nack frame. */
export function parseReply(raw: unknown): Ack | Nack {
  const o = obj(raw, 'message');
  const type = oneOf(o.type, 'type', ['ack', 'nack'] as const);
  const id = uuid(o.id, 'id');
  if (type === 'ack') return { type, id };
  return { type, id, code: str(o.code, 'code', 100), field: str(o.field, 'field', 200) };
}
