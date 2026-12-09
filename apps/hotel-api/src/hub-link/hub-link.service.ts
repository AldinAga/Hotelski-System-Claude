import { Injectable } from '@nestjs/common';

/**
 * The installation's connection to hotel-hub (phase 3). Task 1 leaves only the
 * hook that startServices calls after the licence; Task 3 opens the WebSocket here.
 */
@Injectable()
export class HubLinkService {
  start(): void {
    // Filled by Task 3.
  }
}
