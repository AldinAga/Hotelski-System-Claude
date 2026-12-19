import { Module, type OnModuleInit } from '@nestjs/common';
import { SyncHandlers } from '../sync/handlers';
import { SyncModule } from '../sync/sync.module';
import { TenantsModule } from '../tenants/tenants.module';
import { PortalController, PortalRateLimit } from './portal.controller';
import { PortalPurge } from './portal-purge';
import { PortalService } from './portal.service';

// Guest portal (plan Task 15): portal.invite and portal.revoke from the
// installation, the guest's /v1/portal/:token routes, portal.checkin back to
// the installation and the purge of what the hub held for it.
@Module({
  imports: [SyncModule, TenantsModule],
  controllers: [PortalController],
  providers: [PortalService, PortalPurge, PortalRateLimit],
})
export class PortalModule implements OnModuleInit {
  constructor(
    private readonly handlers: SyncHandlers,
    private readonly portal: PortalService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('portal.invite', (tx, tenantId, msg) => this.portal.invite(tx, tenantId, msg));
    this.handlers.register('portal.revoke', (tx, tenantId, msg) => this.portal.revoke(tx, tenantId, msg));
  }
}
