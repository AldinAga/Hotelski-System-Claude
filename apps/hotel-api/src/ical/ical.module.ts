import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { IcalConvertController } from './ical-convert.controller';
import { IcalConvertService } from './ical-convert.service';
import { IcalFeedsController } from './ical-feeds.controller';
import { IcalFeedsService } from './ical-feeds.service';
import { IcalReconciler } from './ical-reconciler';
import { IcalFetcher, IcalSyncScheduler } from './ical-sync.scheduler';

// iCal calendar sync (phase 4i): feeds and their secrets (Task 4), the pull job and the
// reconciler (Task 5), turning a channel event into a reservation (Task 6). start-services.ts
// starts the job.
@Module({
  imports: [InventoryModule, LicensingModule, ReservationsModule],
  controllers: [IcalFeedsController, IcalConvertController],
  providers: [IcalFeedsService, IcalReconciler, IcalFetcher, IcalSyncScheduler, IcalConvertService],
  exports: [IcalFeedsService, IcalReconciler, IcalSyncScheduler],
})
export class IcalModule {}
