import { Inject, Injectable } from '@nestjs/common';
import type { KeySet, LicenseEnvelope, SignedKeySet, VerifierMemory } from '@platform/licensing';
import { sql } from 'drizzle-orm';
import { DomainError } from '../common/domain-error';
import { installationLicence } from '../db/schema';
import { DB, type Db } from '../db/tokens';
import type { PendingUpdateResult, UpdateTarget } from './heartbeat-payload';

export interface LicenceRecord {
  installationId: string;
  /** SecretBox-sealed base64url Ed25519 seed. */
  privateSeedEnc: string;
  envelope: LicenseEnvelope;
  /** The trusted key set the chain leads to (unsigned, as acceptKeySet returns it). */
  keySet: KeySet;
  /**
   * Every signed key set accepted after the pinned root, oldest first. This,
   * not keySet, is what a restart replays from HOTEL_ROOT_KEYSET: the database
   * is not a trust anchor.
   */
  keyChain: SignedKeySet[];
  memory: VerifierMemory;
  updatedAt: Date;
  /** The last 200 of the Centralni admin to a heartbeat; null before the first. */
  lastContactAt: Date | null;
  /** When the centre said installation_revoked; null while it has not. */
  revokedAt: Date | null;
}

export type ActivationRecord = Omit<LicenceRecord, 'updatedAt' | 'lastContactAt' | 'revokedAt'>;

/** What the update lane keeps between beats and restarts (H7, H20). */
export interface UpdateState {
  target: UpdateTarget | null;
  lastRunVersion: string | null;
  pendingResult: PendingUpdateResult | null;
}

/**
 * CA (installation-api.service.ts, heartbeat): a seq is counted only when seq <= stored + 1,000,000, the stored
 * value being NULL (so 0) before the first counted beat; above that it is 422 seq_out_of_range. The clock floor
 * may lift a seq at most this far above the last seq the centre ACCEPTED; the other half of the window is room
 * for sends that fail (each takes a seq, so a seq is never sent twice).
 */
const MAX_FLOOR_JUMP = 500_000;

// The database or a transaction opened from it.
export type StoreExecutor = Pick<Db, 'insert' | 'select'>;

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
}

// The single installation_licence row. Persistence only: what may be stored
// (verification, acceptance of key sets) is decided by the callers.
//
// Key sets are written only through saveActivation and saveKeyChain, which
// always write key_set and key_chain together so they cannot disagree.
@Injectable()
export class LicenceStore {
  constructor(@Inject(DB) private readonly db: Db) {}

  async get(exec: StoreExecutor = this.db): Promise<LicenceRecord | null> {
    const [row] = await exec.select().from(installationLicence).limit(1);
    if (!row) return null;
    return {
      installationId: row.installationId,
      privateSeedEnc: row.privateSeedEnc,
      envelope: row.envelope as LicenseEnvelope,
      keySet: row.keySet as KeySet,
      keyChain: row.keyChain as SignedKeySet[],
      memory: row.memory as VerifierMemory,
      updatedAt: row.updatedAt,
      lastContactAt: row.lastContactAt,
      revokedAt: row.revokedAt,
    };
  }

  /** Remembers the revocation; the earliest time is kept. */
  async markRevoked(at: Date): Promise<void> {
    await this.db
      .update(installationLicence)
      .set({ revokedAt: sql`coalesce(${installationLicence.revokedAt}, ${at.toISOString()}::timestamptz)` });
  }

  /** Inserts the row; a row already there is 409 already_activated. */
  async saveActivation(record: ActivationRecord, exec: StoreExecutor = this.db): Promise<void> {
    try {
      await exec.insert(installationLicence).values({
        installationId: record.installationId,
        privateSeedEnc: record.privateSeedEnc,
        envelope: record.envelope,
        keySet: record.keySet,
        keyChain: record.keyChain,
        memory: record.memory,
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw alreadyActivated();
      throw err;
    }
  }

  /**
   * Replaces licence and memory together, unless the stored licence has a
   * higher revision (a slower concurrent refresh must not roll it back).
   * A new signed licence also lifts a revocation (revoked_at). Returns whether the row was written.
   */
  async saveLicence(envelope: LicenseEnvelope, memory: VerifierMemory): Promise<boolean> {
    const rows = await this.db
      .update(installationLicence)
      .set({ envelope, memory, revokedAt: null, updatedAt: sql`now()` })
      .where(sql`(${installationLicence.envelope} -> 'payload' ->> 'revision')::bigint <= ${envelope.payload.revision}`)
      .returning({ id: installationLicence.singleton });
    return rows.length > 0;
  }

  /**
   * Replaces the signed chain and the trusted set it leads to, unless the
   * stored trusted set was issued later (a slower concurrent key sync must not
   * roll trust back). Equal issued_at is written (idempotent). Returns whether
   * the row was written.
   */
  async saveKeyChain(chain: SignedKeySet[], trusted: KeySet): Promise<boolean> {
    const rows = await this.db
      .update(installationLicence)
      .set({ keyChain: chain, keySet: trusted, updatedAt: sql`now()` })
      .where(sql`(${installationLicence.keySet} ->> 'issued_at')::timestamptz <= ${trusted.issued_at}::timestamptz`)
      .returning({ id: installationLicence.singleton });
    return rows.length > 0;
  }

  async saveMemory(memory: VerifierMemory): Promise<void> {
    await this.db.update(installationLicence).set({ memory, updatedAt: sql`now()` });
  }

  /**
   * Raises the stored memory to `memory` field by field (the larger revision, the later of each timestamp) in ONE
   * UPDATE, so the row lock serialises concurrent writers and none can lower what another stored: a clock that was
   * set back must not undo the watermark. Skipped (false) when the stored licence is no longer `revision`: a newer
   * licence (saveLicence) legitimately restarts the watermark and an old evaluation must not bring it back.
   */
  async mergeMemory(memory: VerifierMemory, revision: number): Promise<boolean> {
    const m = installationLicence.memory;
    const later = (key: 'maxIssuedAt' | 'lastServerTime' | 'highestNow', next: string | null | undefined) => {
      const stored = sql`(${m} ->> ${sql.raw(`'${key}'`)})`;
      const n = sql`${next ?? null}::text`;
      return sql`CASE WHEN ${stored} IS NULL THEN ${n} WHEN ${n} IS NULL THEN ${stored}
        WHEN ${stored}::timestamptz >= ${n}::timestamptz THEN ${stored} ELSE ${n} END`;
    };
    const rows = await this.db
      .update(installationLicence)
      .set({
        memory: sql`jsonb_build_object(
          'highestRevision', greatest(coalesce((${m} ->> 'highestRevision')::bigint, 0), ${memory.highestRevision}::bigint),
          'maxIssuedAt', ${later('maxIssuedAt', memory.maxIssuedAt)},
          'lastServerTime', ${later('lastServerTime', memory.lastServerTime)},
          'highestNow', ${later('highestNow', memory.highestNow)})`,
        updatedAt: sql`now()`,
      })
      .where(sql`(${installationLicence.envelope} -> 'payload' ->> 'revision')::bigint = ${revision}`)
      .returning({ id: installationLicence.singleton });
    return rows.length > 0;
  }

  /**
   * The next heartbeat seq, taken and stored in one statement (the row lock
   * serialises concurrent callers, so no two get the same value, and a failed
   * send never makes a later beat a repeat). It is the last taken value plus
   * one, or `floor` when that is higher: a database restored from an older dump
   * then still jumps above everything sent before (the caller passes a
   * clock-based floor). The floor is cut at MAX_FLOOR_JUMP above the last seq
   * the centre accepted, never above the last one taken: failed sends do not
   * use up the centre's window.
   */
  async nextHeartbeatSeq(floor: number): Promise<number> {
    const seq = installationLicence.heartbeatSeq;
    const accepted = installationLicence.heartbeatSeqAccepted;
    const [row] = await this.db
      .update(installationLicence)
      .set({
        heartbeatSeq: sql`greatest(${seq} + 1, least(${Math.max(0, Math.floor(floor))}::bigint, ${accepted} + ${MAX_FLOOR_JUMP}))`,
      })
      .returning({ seq });
    if (!row) throw new Error('nextHeartbeatSeq: the installation is not activated');
    return row.seq;
  }

  /** After a 200 to a body that carried `seq`: the window of the next beats is measured from it. Never goes back. */
  async acceptHeartbeatSeq(sent: number): Promise<void> {
    await this.db
      .update(installationLicence)
      .set({ heartbeatSeqAccepted: sql`greatest(${installationLicence.heartbeatSeqAccepted}, ${sent}::bigint)` });
  }

  async setLastContact(at: Date): Promise<void> {
    await this.db.update(installationLicence).set({ lastContactAt: at });
  }

  async getUpdateState(): Promise<UpdateState> {
    const [row] = await this.db
      .select({
        target: installationLicence.updateTarget,
        lastRunVersion: installationLicence.lastRunVersion,
        pendingResult: installationLicence.pendingUpdateResult,
      })
      .from(installationLicence)
      .limit(1);
    return {
      target: (row?.target ?? null) as UpdateTarget | null,
      lastRunVersion: row?.lastRunVersion ?? null,
      pendingResult: (row?.pendingResult ?? null) as PendingUpdateResult | null,
    };
  }

  async setUpdateTarget(target: UpdateTarget | null): Promise<void> {
    await this.db.update(installationLicence).set({ updateTarget: target });
  }

  async setLastRunVersion(version: string | null): Promise<void> {
    await this.db.update(installationLicence).set({ lastRunVersion: version });
  }

  async setPendingUpdateResult(result: PendingUpdateResult | null): Promise<void> {
    await this.db.update(installationLicence).set({ pendingUpdateResult: result });
  }
}

export function alreadyActivated(): DomainError {
  return new DomainError('already_activated', 'Instalacija je već aktivirana.', 409);
}
