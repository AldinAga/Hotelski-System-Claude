import { Injectable } from '@nestjs/common';
import type { HeartbeatBody, HeartbeatContributor } from '../heartbeat-payload';

/**
 * Owns updateResult and the stored update target (installation_licence
 * update_target, last_run_version, pending_update_result, through LicenceStore).
 * Phase 6 task 2 fills it in; until then it has nothing true to say.
 */
@Injectable()
export class UpdateContributor implements HeartbeatContributor {
  readonly name = 'update';

  async fields(): Promise<Partial<HeartbeatBody>> {
    return {};
  }
}
