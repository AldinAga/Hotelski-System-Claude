import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { InventoryService } from './inventory.service';
import { UnitBlocksController } from './unit-blocks.controller';
import { UnitBlocksService } from './unit-blocks.service';

// InventoryService is the only writer of inventory_day; other modules import
// this one and call it inside their own transactions. UnitBlocksService asks the
// licence whether hotel.channels is on (a channel block can be deleted by hand without it).
@Module({
  imports: [LicensingModule],
  controllers: [UnitBlocksController],
  providers: [InventoryService, UnitBlocksService],
  exports: [InventoryService, UnitBlocksService],
})
export class InventoryModule {}
