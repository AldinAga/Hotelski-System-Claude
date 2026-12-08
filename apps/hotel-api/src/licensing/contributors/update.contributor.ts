import { Injectable, Logger } from '@nestjs/common';
import type { HeartbeatAnswer, HeartbeatBody, HeartbeatContributor, PendingUpdateResult } from '../heartbeat-payload';
import { APP_VERSION } from '../licence.service';
import { LicenceStore } from '../licence.store';

/**
 * Owns updateResult and the stored update target (installation_licence
 * update_target, last_run_version, pending_update_result, through LicenceStore).
 *
 * Report only (H7): the target the centre announces is kept for the licence
 * screen, nothing is applied. The one result ever sent is "succeeded" (H20),
 * because the only fact the API has is that it now runs the targeted version.
 */
@Injectable()
export class UpdateContributor implements HeartbeatContributor {
  readonly name = 'update';
  private readonly logger = new Logger(UpdateContributor.name);
  private started: Promise<void> | null = null;

  constructor(private readonly store: LicenceStore) {}
  /** The result the last body carried; cleared in the store only once the centre answered 200 to it. */
  private carried: PendingUpdateResult | null = null;

  async fields(): Promise<Partial<HeartbeatBody>> {
    await this.start();
    const { pendingResult } = await this.store.getUpdateState();
    this.carried = pendingResult;
    return pendingResult ? { updateResult: pendingResult } : {};
  }

  async acknowledged(answer: HeartbeatAnswer): Promise<void> {
    if (this.carried) {
      this.carried = null;
      await this.store.setPendingUpdateResult(null);
    }
    // undefined = an older centre that does not say: keep what we have. null = nothing to do: clear it.
    if (answer.target !== undefined) await this.store.setUpdateTarget(answer.target);
  }

  /**
   * H20, once per process. Lazy (first heartbeat) because migrations run after
   * Nest has built the providers, and the first beat is the first moment the
   * columns are certain to exist. A failure is not remembered: the next beat retries.
   */
  private start(): Promise<void> {
    this.started ??= this.announceRunningVersion().catch((err) => {
      this.started = null;
      this.logger.warn(`Running version not recorded: ${(err as Error)?.message}`);
    });
    return this.started;
  }

  /**
   * Queues "succeeded" only when the version now running differs from the one
   * that ran before AND equals the stored target. A first run (nothing recorded
   * yet) only records: the installation was not updated, it was activated.
   */
  async announceRunningVersion(running: string = APP_VERSION): Promise<void> {
    const { target, lastRunVersion } = await this.store.getUpdateState();
    if (lastRunVersion === running) return;
    // A result still unsent from an earlier update is replaced: the newest fact wins.
    if (lastRunVersion !== null && target?.version === running) {
      await this.store.setPendingUpdateResult({ status: 'succeeded', version: running, at: new Date().toISOString() });
    }
    await this.store.setLastRunVersion(running);
  }
}
