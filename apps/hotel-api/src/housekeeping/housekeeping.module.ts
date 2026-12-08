import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { HousekeepingController } from './housekeeping.controller';
import { HousekeepingService } from './housekeeping.service';

// Housekeeping core. StaysModule imports this module for the check-out hook;
// it must never import StaysModule (a Nest cycle).
@Module({
  imports: [LicensingModule],
  controllers: [HousekeepingController],
  providers: [HousekeepingService],
  exports: [HousekeepingService],
})
export class HousekeepingModule {}
