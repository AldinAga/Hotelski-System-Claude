import { Module } from '@nestjs/common';
import { AriModule } from './ari/ari.module';
import { DatabaseModule } from './db/database.module';
import { HealthController } from './health.controller';
import { PaymentsModule } from './payments/payments.module';
import { PortalModule } from './portal/portal.module';
import { PublicApiModule } from './public-api/public-api.module';
import { SitesModule } from './sites/sites.module';
import { SyncModule } from './sync/sync.module';
import { TenantsModule } from './tenants/tenants.module';

@Module({
  imports: [DatabaseModule, TenantsModule, SyncModule, AriModule, PublicApiModule, SitesModule, PaymentsModule, PortalModule],
  controllers: [HealthController],
})
export class AppModule {}
