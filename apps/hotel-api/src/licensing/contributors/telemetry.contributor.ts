import { Injectable } from '@nestjs/common';
import type { HeartbeatBody, HeartbeatContributor } from '../heartbeat-payload';

/**
 * Owns uptimeSec, services and errorCount (heartbeat-payload.ts FIELD_OWNER).
 * Phase 6 task 1 fills it in; until then it has nothing true to say.
 */
@Injectable()
export class TelemetryContributor implements HeartbeatContributor {
  readonly name = 'telemetry';

  async fields(): Promise<Partial<HeartbeatBody>> {
    return {};
  }
}
