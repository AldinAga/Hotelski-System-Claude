import { Injectable } from '@nestjs/common';

/**
 * The two deadlines of a booking request (reply, expiry; plan R9). Task 1 leaves
 * only the hook that startServices calls; Task 6 starts the timer here.
 */
@Injectable()
export class BookingRequestDeadlines {
  start(): void {
    // Filled by Task 6.
  }
}
