import { Module } from '@nestjs/common';
import { TenantsModule } from '../tenants/tenants.module';
import { DeliveryService } from './delivery.service';
import { SyncHandlers } from './handlers';
import { SyncGateway } from './sync.gateway';
import { SyncService } from './sync.service';

// The channel with installations. Modules that handle messages import
// SyncModule and call SyncHandlers.register in onModuleInit; modules that send
// to an installation use DeliveryService.enqueue.
@Module({
  imports: [TenantsModule],
  providers: [SyncHandlers, DeliveryService, SyncService, SyncGateway],
  exports: [SyncHandlers, DeliveryService],
})
export class SyncModule {}
