import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { AllowApiKey, CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { ICAL_MODULE, IcalFeedsService, type IcalFeedView } from './ical-feeds.service';
import { IcalSyncScheduler } from './ical-sync.scheduler';

// Module hotel.channels. The list is for the front desk too (ical.view); every change is for owner and
// manager (ical.manage). Each handler states its own roles: a method added later without @Roles would
// otherwise inherit the front desk's.
@Controller('ical/feeds')
export class IcalFeedsController {
  constructor(
    private readonly feeds: IcalFeedsService,
    private readonly sync: IcalSyncScheduler,
  ) {}

  @Get()
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(ICAL_MODULE, 'ical.view')
  list(): Promise<IcalFeedView[]> {
    return this.feeds.list();
  }

  /** `{ unitId, direction, channel, url? }`; exportUrl is in this response only. Its token is a lasting access: never an automation key. */
  @Post()
  @RejectApiKey()
  @Roles('owner', 'manager')
  @LicensedAction(ICAL_MODULE, 'ical.manage')
  create(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<{ feed: IcalFeedView; exportUrl?: string }> {
    return this.feeds.create(user, body);
  }

  @Patch(':id')
  @Roles('owner', 'manager')
  @LicensedAction(ICAL_MODULE, 'ical.manage')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<IcalFeedView> {
    return this.feeds.update(user, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles('owner', 'manager')
  @LicensedAction(ICAL_MODULE, 'ical.manage')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<void> {
    return this.feeds.remove(user, id);
  }

  /** Pull now (the front desk too). 429 ical_refresh_too_soon, 409 ical_pull_in_progress; 403 licence_expired_refresh from the service; not in safe mode (owner decision 20.12.2026). */
  @Post(':id/refresh')
  @AllowApiKey()
  @HttpCode(200)
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(ICAL_MODULE, 'ical.refresh')
  refresh(@Param('id') id: string): Promise<IcalFeedView> {
    return this.sync.refreshNow(id);
  }

  @Post(':id/rotate')
  @RejectApiKey()
  @HttpCode(200)
  @Roles('owner', 'manager')
  @LicensedAction(ICAL_MODULE, 'ical.manage')
  rotate(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<{ feed: IcalFeedView; exportUrl: string }> {
    return this.feeds.rotate(user, id);
  }
}
