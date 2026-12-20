import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { IcalFeedsController } from './ical-feeds.controller';
import { IcalFeedsService } from './ical-feeds.service';

// iCal calendar sync (phase 4i). Task 4: feeds and their secrets; the pull job is Task 5.
@Module({
  imports: [InventoryModule, LicensingModule],
  controllers: [IcalFeedsController],
  providers: [IcalFeedsService],
  exports: [IcalFeedsService],
})
export class IcalModule {}
