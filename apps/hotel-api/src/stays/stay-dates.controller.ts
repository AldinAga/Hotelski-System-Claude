import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { StayDatesService, type ChangeDatesPreview } from './stay-dates.service';

// Changing the dates of a stay, hotel.core, for the front desk (receptionist, manager, owner).
// Both routes are reservation.update, so safe mode blocks them (nothing new is sold or moved after expiry).

@Controller('stays')
@Roles('owner', 'manager', 'receptionist')
export class StayDatesController {
  constructor(private readonly dates: StayDatesService) {}

  @Get(':id/change-dates-preview')
  @LicensedAction('hotel.core', 'reservation.update')
  preview(@Param('id') id: string, @Query() query: Record<string, unknown>): Promise<ChangeDatesPreview> {
    return this.dates.preview(id, query);
  }

  @Post(':id/change-dates')
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.update')
  change(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.dates.change(id, body, actor);
  }
}
