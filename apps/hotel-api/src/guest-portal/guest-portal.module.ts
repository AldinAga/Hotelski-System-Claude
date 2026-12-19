import { Module } from '@nestjs/common';
import { HubLinkModule } from '../hub-link/hub-link.module';
import { LicensingModule } from '../licensing/licensing.module';
import { MailModule } from '../mail/mail.module';
import { GuestPortalController, PortalSettingsController } from './guest-portal.controller';
import { GuestPortalService } from './guest-portal.service';

// Guest portal invitations and online check-in (phase 3, Task 15).
// ReservationsModule and StaysModule import this module for the revoke hook
// (cancel, last check-out); it must never import either of them (a Nest cycle),
// so it reads reservations and stays with its own SQL.
@Module({
  imports: [HubLinkModule, LicensingModule, MailModule],
  controllers: [GuestPortalController, PortalSettingsController],
  providers: [GuestPortalService],
  exports: [GuestPortalService],
})
export class GuestPortalModule {}
