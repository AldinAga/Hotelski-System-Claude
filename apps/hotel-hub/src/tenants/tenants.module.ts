import { Module } from '@nestjs/common';
import { CentralAdminClient } from '../licensing/central-admin.client';
import { TenantLicenceService } from '../licensing/tenant-licence.service';
import { TenantModuleGuard } from '../licensing/tenant-module.guard';
import { PairingController } from './pairing.controller';
import { TenantsService } from './tenants.service';

// Also home of the tenant licence (preflight N35): modules that guard public
// routes with @TenantModule import TenantsModule.
@Module({
  controllers: [PairingController],
  providers: [TenantsService, CentralAdminClient, TenantLicenceService, TenantModuleGuard],
  exports: [TenantsService, TenantLicenceService, TenantModuleGuard],
})
export class TenantsModule {}
