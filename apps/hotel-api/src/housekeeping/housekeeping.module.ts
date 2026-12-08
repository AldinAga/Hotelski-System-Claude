import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { CleanersController } from './cleaners.controller';
import { CleanersService, PublicCleanerService } from './cleaners.service';
import { HousekeepingController } from './housekeeping.controller';
import { HousekeepingService } from './housekeeping.service';
import { PublicCleanerController } from './public-cleaner.controller';

// Housekeeping core. StaysModule imports this module for the check-out hook;
// it must never import StaysModule (a Nest cycle).
@Module({
  imports: [LicensingModule],
  controllers: [HousekeepingController, CleanersController, PublicCleanerController],
  providers: [HousekeepingService, CleanersService, PublicCleanerService],
  exports: [HousekeepingService],
})
export class HousekeepingModule {}
