import { Module } from '@nestjs/common';
import { GuestPortalModule } from '../guest-portal/guest-portal.module';
import { HubLinkModule } from '../hub-link/hub-link.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { MailModule } from '../mail/mail.module';
import { RatesModule } from '../rates/rates.module';
import { ReservationsController, StaysController } from './reservations.controller';
import { ReservationsService } from './reservations.service';

// ReservationsService.book is the one way any source makes a stay (spec 5.7).
// GuestPortalModule: cancel revokes the portal link (Task 15).
// HubLinkModule: cancel withdraws pending card links at the hub (card_link.cancel).
@Module({
  imports: [InventoryModule, RatesModule, MailModule, LicensingModule, GuestPortalModule, HubLinkModule],
  controllers: [ReservationsController, StaysController],
  providers: [ReservationsService],
  exports: [ReservationsService],
})
export class ReservationsModule {}
