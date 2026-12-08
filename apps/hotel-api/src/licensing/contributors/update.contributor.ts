import { Injectable } from '@nestjs/common';
import type { HeartbeatAnswer, HeartbeatBody, HeartbeatContributor } from '../heartbeat-payload';
import { LicenceStore } from '../licence.store';

/**
 * Owns updateResult and the stored update target (installation_licence
 * update_target, last_run_version, pending_update_result, through LicenceStore).
 * Phase 6 task 2 fills it in; until then it has nothing true to say.
 */
@Injectable()
export class UpdateContributor implements HeartbeatContributor {
  readonly name = 'update';

  constructor(private readonly store: LicenceStore) {}

  async fields(): Promise<Partial<HeartbeatBody>> {
    void this.store;
    return {};
  }

  async acknowledged(_answer: HeartbeatAnswer): Promise<void> {}

  async announceRunningVersion(_running?: string): Promise<void> {}
}
