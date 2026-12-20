import { Module } from '@nestjs/common';
import { HubLinkModule } from '../hub-link/hub-link.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LicensingModule } from '../licensing/licensing.module';
import { MailModule } from '../mail/mail.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { BookingRequestDeadlines } from './booking-request-deadlines';
import { BookingRequestsController, OnlineSettingsController } from './booking-requests.controller';
import { BookingRequestsService } from './booking-requests.service';
import { WidgetSettingsService } from './widget-settings.service';

// Booking requests from the hub and the online booking settings (phase 3, Task 6).
@Module({
  imports: [HubLinkModule, InventoryModule, LicensingModule, MailModule, ReservationsModule],
  controllers: [BookingRequestsController, OnlineSettingsController],
  providers: [BookingRequestsService, WidgetSettingsService, BookingRequestDeadlines],
  exports: [BookingRequestDeadlines],
})
export class BookingRequestsModule {}
