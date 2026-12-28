import { Body, Controller, Get, Put } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { BusinessDayService, type BusinessDayView } from './business-day.service';
import { SettingsService, type PropertySettings } from './settings.service';

// Both are hotel.folio (preflight F29): the business day, the automatic close
// and the VAT rates belong to the folio. Reading works in safe mode
// (business_day.status, settings.view); changing settings does not. Closing the
// day (POST /business-day/close) and the closed days are NightAuditController.
// The open day has its own action, business_day.status, apart from the closed days
// and their reports (business_day.view): it is what the close needs, so it stays
// readable under a suspension or a revocation (SUSPENDED_STILL_ALLOWED, owner
// decision 2026-12-28). It carries no guest data: blockers name the reservation
// number and the unit only.

@Controller('business-day')
@Roles('owner', 'manager', 'receptionist')
export class BusinessDayController {
  constructor(private readonly days: BusinessDayService) {}

  @Get()
  @LicensedAction('hotel.folio', 'business_day.status')
  view(): Promise<BusinessDayView> {
    return this.days.view();
  }
}

@Controller('settings/business')
@Roles('owner', 'manager')
export class BusinessSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @LicensedAction('hotel.folio', 'settings.view')
  get(): Promise<PropertySettings> {
    return this.settings.get();
  }

  // The VAT rates are fiscal parameters: never an automation key.
  @Put()
  @RejectApiKey()
  @LicensedAction('hotel.folio', 'settings.manage')
  update(@CurrentUser() actor: AuthUser, @Body() body: unknown): Promise<PropertySettings> {
    return this.settings.update(body, actor);
  }
}
