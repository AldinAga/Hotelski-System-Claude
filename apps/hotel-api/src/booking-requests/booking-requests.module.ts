import { Module } from '@nestjs/common';
import { BookingRequestDeadlines } from './booking-request-deadlines';

@Module({
  providers: [BookingRequestDeadlines],
  exports: [BookingRequestDeadlines],
})
export class BookingRequestsModule {}
