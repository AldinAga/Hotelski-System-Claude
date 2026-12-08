import { Injectable } from '@nestjs/common';
import type { HeartbeatBody, HeartbeatContributor } from '../heartbeat-payload';

/**
 * Owns metrics (the keys of product/manifest.json metric_types). Phase 6
 * task 1 fills it in; until then it has nothing true to say.
 */
@Injectable()
export class MetricsContributor implements HeartbeatContributor {
  readonly name = 'metrics';

  async fields(): Promise<Partial<HeartbeatBody>> {
    return {};
  }
}
