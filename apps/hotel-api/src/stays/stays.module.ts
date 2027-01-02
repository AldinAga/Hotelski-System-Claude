import { Module } from '@nestjs/common';
import { BusinessDayModule } from '../business-day/business-day.module';
import { EturistaModule } from '../eturista/eturista.module';
import { FolioModule } from '../folio/folio.module';
import { GuestPortalModule } from '../guest-portal/guest-portal.module';
import { GuestsModule } from '../guests/guests.module';
import { HousekeepingModule } from '../housekeeping/housekeeping.module';
import { HubLinkModule } from '../hub-link/hub-link.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { StayDatesController } from './stay-dates.controller';
import { StayDatesService } from './stay-dates.service';
import { StayLifecycleController } from './stay-lifecycle.controller';
import { StayLifecycleService } from './stay-lifecycle.service';
import { StayUnitMoveController } from './stay-unit-move.controller';
import { StayUnitMoveService } from './stay-unit-move.service';

// Check-in and check-out (Task 5): the business day (lockOpen), the folio,
// the primary guest and, for an early departure, the inventory.
// StayDatesService (change of dates) prices added nights through ReservationsService
// and withdraws a voided card link at the hub (HubOutbox, card_link.cancel).
@Module({
  imports: [BusinessDayModule, EturistaModule, FolioModule, GuestPortalModule, GuestsModule, HousekeepingModule, HubLinkModule, InventoryModule, ReservationsModule],
  controllers: [StayLifecycleController, StayDatesController, StayUnitMoveController],
  providers: [StayLifecycleService, StayDatesService, StayUnitMoveService],
  exports: [StayLifecycleService],
})
export class StaysModule {}
