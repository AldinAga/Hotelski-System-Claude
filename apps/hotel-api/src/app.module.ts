import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth/auth.guard';
import { AuthModule } from './auth/auth.module';
import { BusinessDayModule } from './business-day/business-day.module';
import { CalendarModule } from './calendar/calendar.module';
import { CompaniesModule } from './companies/companies.module';
import { DatabaseModule } from './db/database.module';
import { FolioModule } from './folio/folio.module';
import { GuestsModule } from './guests/guests.module';
import { HealthController } from './health.controller';
import { HousekeepingModule } from './housekeeping/housekeeping.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { InventoryModule } from './inventory/inventory.module';
import { NightAuditModule } from './business-day/night-audit.module';
import { LegalModule } from './legal/legal.module';
import { MailModule } from './mail/mail.module';
import { LicenceGuard } from './licensing/licence.guard';
import { LicensingModule } from './licensing/licensing.module';
import { PosLinkModule } from './pos-link/pos-link.module';
import { RatesModule } from './rates/rates.module';
import { SefModule } from './sef/sef.module';
import { StaysModule } from './stays/stays.module';
import { ReservationsModule } from './reservations/reservations.module';
import { UnitsModule } from './units/units.module';
import { BookingRequestsModule } from './booking-requests/booking-requests.module';
import { GalleryModule } from './gallery/gallery.module';
import { GuestPortalModule } from './guest-portal/guest-portal.module';
import { HubLinkModule } from './hub-link/hub-link.module';
import { OnlinePaymentsModule } from './online-payments/online-payments.module';
import { WebsiteModule } from './website/website.module';
import { IcalModule } from './ical/ical.module';
import { ReportsModule } from './reports/reports.module';
import { FrontDeskModule } from './front-desk/front-desk.module';
import { EturistaModule } from './eturista/eturista.module';

// The two global guards, in the order Nest runs them: who you are first
// (401 without a session, unless @Public), then whether the licence allows
// the route (@LicensedAction / @Unlicensed). Keep this order: an anonymous
// caller must get 401, not a licence answer. test/auth.e2e-spec.ts pins it.
@Module({
  imports: [DatabaseModule, LicensingModule, AuthModule, InventoryModule, UnitsModule, RatesModule, ReservationsModule, CalendarModule, GuestsModule, BusinessDayModule, FolioModule, NightAuditModule, StaysModule, HousekeepingModule, MaintenanceModule, LegalModule, MailModule, PosLinkModule, CompaniesModule, SefModule, HubLinkModule, BookingRequestsModule, GalleryModule, WebsiteModule, OnlinePaymentsModule, GuestPortalModule, IcalModule, ReportsModule, FrontDeskModule, EturistaModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: LicenceGuard },
  ],
})
export class AppModule {}
