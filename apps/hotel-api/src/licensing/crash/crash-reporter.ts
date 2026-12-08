import { Injectable } from '@nestjs/common';

/**
 * Sends crash reports to the Centralni admin (H10, H21). Phase 6 task 3 fills
 * it in: the listener on ServerErrors, the outbox and the sender loop. Until
 * then start() does nothing, and nothing is reported.
 */
@Injectable()
export class CrashReporter {
  start(): void {
    // Nothing yet.
  }
}
