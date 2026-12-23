import { Controller, Get, Query } from '@nestjs/common';
import { Roles } from '../auth/auth.guard';
import { LicensedAction } from '../licensing/licensed-action';
import { FrontDeskService, type FrontDeskBoard } from './front-desk.service';

// Arrivals, departures and guests in the house, hotel.core, for the front desk only (housekeeping has no
// reservation routes). reservation.view is in SAFE_MODE_ALLOWED, so safe mode still reads; hard_lock does not.

@Controller('front-desk')
@Roles('owner', 'manager', 'receptionist')
export class FrontDeskController {
  constructor(private readonly frontDesk: FrontDeskService) {}

  @Get('board')
  @LicensedAction('hotel.core', 'reservation.view')
  board(@Query() query: Record<string, unknown>): Promise<FrontDeskBoard> {
    return this.frontDesk.board(query);
  }
}
