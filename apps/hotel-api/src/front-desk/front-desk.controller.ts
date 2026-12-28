import { Controller, Get, Query, Req } from '@nestjs/common';
import { Roles } from '../auth/auth.guard';
import type { LicenceRequest } from '../licensing/licence.guard';
import { InHouseRead, LicensedAction } from '../licensing/licensed-action';
import { FrontDeskService, type FrontDeskBoard } from './front-desk.service';

// Arrivals, departures and guests in the house, hotel.core, for the front desk only (housekeeping has no
// reservation routes). reservation.view is in SAFE_MODE_ALLOWED, so safe mode still reads; hard_lock does not.
// Under a suspension or revocation (@InHouseRead) only the guests in the house: departures and inHouse;
// arrivalsHidden names the lock, so the screen does not guess it from GET /licence.

@Controller('front-desk')
@Roles('owner', 'manager', 'receptionist')
export class FrontDeskController {
  constructor(private readonly frontDesk: FrontDeskService) {}

  @Get('board')
  @InHouseRead()
  @LicensedAction('hotel.core', 'reservation.view')
  board(@Query() query: Record<string, unknown>, @Req() req: LicenceRequest): Promise<FrontDeskBoard> {
    return this.frontDesk.board(query, { arrivalsHidden: req.licenceInHouseOnly?.code ?? null });
  }
}
