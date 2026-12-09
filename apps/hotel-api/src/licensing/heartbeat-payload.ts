import type { Logger } from '@nestjs/common';
import { HOTEL_PROTOCOL_VERSION } from './protocol';

// The heartbeat body is built here, from fields that contributors own. Which
// contributor owns which field is frozen (FIELD_OWNER), so the lanes that add
// telemetry, update results and metrics never edit the same file.

export interface UpdateTarget {
  version: string;
  channel: 'stable' | 'beta';
  artifacts: Array<{ name: string; ref: string; digest: string }>;
  protocolMin: number;
  protocolMax: number;
  notes: string | null;
}

/** H20: the only result the hotel ever reports; there is no updater that could fail or roll back. */
export interface PendingUpdateResult {
  status: 'succeeded';
  version: string;
  at: string;
}

export interface HeartbeatBody {
  version: string;
  protocolVersion: number;
  seq: number;
  uptimeSec?: number;
  services?: Record<string, 'ok' | 'degraded' | 'down'>;
  errorCount?: number;
  updateResult?: PendingUpdateResult;
  metrics?: Record<string, number | string | boolean>;
}

/** What a centre from before phase 3 accepts, and what the hotel falls back to (H14). */
export interface VersionOnlyBody {
  version: string;
}

/** The parts of the heartbeat answer the hotel reads. `target` undefined means "unknown", null means "nothing to do". */
export interface HeartbeatAnswer {
  serverTime: string;
  latestRevision: number | null;
  releaseChannel?: 'stable' | 'beta';
  target?: UpdateTarget | null;
}

export interface HeartbeatContributor {
  readonly name: string;
  /** Fields this contributor owns (FIELD_OWNER); {} when it has nothing true to report. */
  fields(): Promise<Partial<HeartbeatBody>>;
  /** Called after a 200 for a body that carried the contributors' fields, with the parsed answer. */
  acknowledged?(answer: HeartbeatAnswer): Promise<void>;
}

export const HEARTBEAT_CONTRIBUTORS = Symbol('HEARTBEAT_CONTRIBUTORS');

/**
 * Field to owner. 'core' is the licence service itself. lastBackupAt is absent
 * on purpose: nothing may send it until an installation backup exists (H9).
 */
export const FIELD_OWNER: Readonly<Record<string, string>> = Object.freeze({
  version: 'core',
  protocolVersion: 'core',
  seq: 'core',
  uptimeSec: 'telemetry',
  services: 'telemetry',
  errorCount: 'telemetry',
  metrics: 'metrics',
  updateResult: 'update',
});

export const CONTRIBUTOR_TIMEOUT_MS = 3_000;

type Log = Pick<Logger, 'warn' | 'error'>;

/** Throws when `fields` has a key that `contributor` does not own (or that nobody owns). */
export function assertOwnership(contributor: string, fields: object): void {
  const foreign = Object.keys(fields).filter((key) => FIELD_OWNER[key] !== contributor);
  if (foreign.length > 0) {
    throw new Error(`Heartbeat contributor ${contributor} returned fields it does not own: ${foreign.join(', ')}`);
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/** Calls `fn` at once (its timers start now) and turns a synchronous throw into a rejection. */
function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (err) {
    return Promise.reject(err);
  }
}

async function collect(
  contributor: HeartbeatContributor,
  timeoutMs: number,
  logger: Log,
): Promise<Partial<HeartbeatBody> | null> {
  let fields: Partial<HeartbeatBody>;
  try {
    fields = await withTimeout(run(() => contributor.fields()), timeoutMs);
  } catch (err) {
    logger.warn(`Heartbeat contributor ${contributor.name} skipped: ${(err as Error)?.message}`);
    return null;
  }
  try {
    assertOwnership(contributor.name, fields);
  } catch (err) {
    // A contributor in breach contributes nothing: its other fields are not trusted either.
    logger.error((err as Error).message);
    return null;
  }
  return fields;
}

const contributed = new WeakMap<HeartbeatBody, Set<string>>();

/** Names of the contributors whose fields are in the body: only they may be told the centre's answer. */
export function contributedBy(body: HeartbeatBody): ReadonlySet<string> {
  return contributed.get(body) ?? new Set();
}

/**
 * version, protocolVersion and seq always; every contributor's fields on top.
 * A contributor that throws, hangs past `timeoutMs` or returns a field it does
 * not own is logged and skipped: the beat always goes.
 */
export async function buildHeartbeatBody(input: {
  version: string;
  seq: number;
  contributors: readonly HeartbeatContributor[];
  logger: Log;
  timeoutMs?: number;
}): Promise<HeartbeatBody> {
  const timeoutMs = input.timeoutMs ?? CONTRIBUTOR_TIMEOUT_MS;
  const collected = await Promise.all(input.contributors.map((c) => collect(c, timeoutMs, input.logger)));
  const body: HeartbeatBody = { version: input.version, protocolVersion: HOTEL_PROTOCOL_VERSION, seq: input.seq };
  const included = new Set<string>();
  contributed.set(body, included);
  for (const [i, fields] of collected.entries()) {
    if (!fields) continue;
    included.add(input.contributors[i].name);
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) (body as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return body;
}

/** Tells every contributor the answer of a 200. One that throws or hangs does not hold up the others. */
export async function acknowledgeAll(
  contributors: readonly HeartbeatContributor[],
  answer: HeartbeatAnswer,
  logger: Log,
  timeoutMs: number = CONTRIBUTOR_TIMEOUT_MS,
): Promise<void> {
  await Promise.all(
    contributors.map(async (c) => {
      if (!c.acknowledged) return;
      try {
        await withTimeout(run(() => c.acknowledged!(answer)), timeoutMs);
      } catch (err) {
        logger.warn(`Heartbeat contributor ${c.name} could not take the answer: ${(err as Error)?.message}`);
      }
    }),
  );
}
