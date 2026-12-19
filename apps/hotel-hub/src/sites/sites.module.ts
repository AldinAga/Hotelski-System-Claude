import { Module, type OnModuleInit } from '@nestjs/common';
import { SyncHandlers } from '../sync/handlers';
import { SyncModule } from '../sync/sync.module';
import { TenantsModule } from '../tenants/tenants.module';
import { BlobStore } from './blob-store';
import { BlobsController } from './blobs.controller';
import { DomainsService } from './domains.service';
import { SitesController } from './sites.controller';
import { SitesService } from './sites.service';
import { TlsAskController } from './tls-ask.controller';

// Hotel websites (plan Task 11): image uploads, site.publish / site.rollback,
// what hotel-hub-web needs to serve a site, and the hotel's own domain.
@Module({
  imports: [SyncModule, TenantsModule],
  controllers: [BlobsController, SitesController, TlsAskController],
  providers: [BlobStore, SitesService, DomainsService],
  exports: [SitesService],
})
export class SitesModule implements OnModuleInit {
  constructor(
    private readonly handlers: SyncHandlers,
    private readonly sites: SitesService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('site.publish', (tx, tenantId, msg) => this.sites.publish(tx, tenantId, msg));
    this.handlers.register('site.rollback', (tx, tenantId, msg) => this.sites.rollback(tx, tenantId, msg));
  }
}
