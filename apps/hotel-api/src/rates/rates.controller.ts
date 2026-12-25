import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { refuseKeyFields } from '../auth/api-key-fields';
import { AllowApiKey, CurrentUser, Roles, type AuthRequest } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { RatesService, type RateDayView, type RatePlanView } from './rates.service';

// Reading is open to every signed-in role (and to safe mode); changes are
// owner and manager only. A write automation key may make and change plans
// (their discounts too) and their daily prices (wave 1, docs/contracts/mcp-keys.md).

@Controller('rate-plans')
export class RatesController {
  constructor(private readonly rates: RatesService) {}

  @Get()
  @LicensedAction('hotel.core', 'rate.view')
  list(): Promise<RatePlanView[]> {
    return this.rates.listPlans();
  }

  @Post()
  @AllowApiKey()
  @LicensedAction('hotel.core', 'rate.manage')
  @Roles('owner', 'manager')
  create(@CurrentUser() actor: AuthUser, @Body() body: unknown): Promise<RatePlanView> {
    return this.rates.createPlan(actor, body);
  }

  @Patch(':id')
  @AllowApiKey()
  @LicensedAction('hotel.core', 'rate.manage')
  @Roles('owner', 'manager')
  update(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest): Promise<RatePlanView> {
    // The board is read live for guests already in house (pos-link.service.ts): changing it changes what the till charges.
    refuseKeyFields(req, body, ['board']);
    return this.rates.updatePlan(actor, id, body);
  }

  @Get(':id/days')
  @LicensedAction('hotel.core', 'rate.view')
  days(
    @Param('id') id: string,
    @Query('scope') scope: unknown,
    @Query('from') from: unknown,
    @Query('to') to: unknown,
  ): Promise<RateDayView[]> {
    return this.rates.listDays(id, { scope, from, to });
  }

  @Put(':id/days')
  @AllowApiKey()
  @LicensedAction('hotel.core', 'rate.manage')
  @Roles('owner', 'manager')
  setDays(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<{ days: number }> {
    return this.rates.setDays(actor, id, body);
  }
}
