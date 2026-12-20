import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { CalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';

// Reads units, stays, blocks and inventory_day; writes nothing. Inventory gives the property's today and
// licensing whether hotel.channels is on (the iCal event keys of channel blocks).
@Module({
  imports: [InventoryModule, LicensingModule],
  controllers: [CalendarController],
  providers: [CalendarService],
})
export class CalendarModule {}
