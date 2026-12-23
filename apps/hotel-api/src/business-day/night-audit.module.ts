import { Module } from '@nestjs/common';
import { FolioModule } from '../folio/folio.module';
import { GuestPortalModule } from '../guest-portal/guest-portal.module';
import { HubLinkModule } from '../hub-link/hub-link.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { BusinessDayModule } from './business-day.module';
import { NightAuditController } from './night-audit.controller';
import { NightAuditScheduler } from './night-audit.scheduler';
import { NightAuditService } from './night-audit.service';

// The night audit (Task 6) in its own module (preflight F7): it needs the
// folio, and FolioModule already imports BusinessDayModule, so putting it in
// BusinessDayModule would make a cycle. No forwardRef. HubLinkModule: a no-show
// withdraws its pending card link at the hub (card_link.cancel).
@Module({
  imports: [BusinessDayModule, FolioModule, GuestPortalModule, HubLinkModule, InventoryModule, LicensingModule],
  controllers: [NightAuditController],
  providers: [NightAuditService, NightAuditScheduler],
  exports: [NightAuditScheduler],
})
export class NightAuditModule {}
