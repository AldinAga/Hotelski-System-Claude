import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { MaintenanceController } from './maintenance.controller';
import { MaintenanceService } from './maintenance.service';

// Maintenance issues. Blocks are made and removed through UnitBlocksService
// (InventoryModule), inside the issue's own transaction.
@Module({
  imports: [LicensingModule, InventoryModule],
  controllers: [MaintenanceController],
  providers: [MaintenanceService],
})
export class MaintenanceModule {}
