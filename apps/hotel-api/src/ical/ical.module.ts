import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { IcalFeedsController } from './ical-feeds.controller';
import { IcalFeedsService } from './ical-feeds.service';
import { IcalReconciler } from './ical-reconciler';
import { IcalFetcher, IcalSyncScheduler } from './ical-sync.scheduler';

// iCal calendar sync (phase 4i): feeds and their secrets (Task 4), the pull job and the
// reconciler (Task 5). start-services.ts starts the job.
@Module({
  imports: [InventoryModule, LicensingModule],
  controllers: [IcalFeedsController],
  providers: [IcalFeedsService, IcalReconciler, IcalFetcher, IcalSyncScheduler],
  exports: [IcalFeedsService, IcalReconciler, IcalSyncScheduler],
})
export class IcalModule {}
