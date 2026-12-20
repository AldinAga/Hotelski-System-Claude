import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { ICAL_MODULE, IcalFeedsService, type IcalFeedView } from './ical-feeds.service';

// Module hotel.channels. The list is for the front desk too (ical.view); every change is for owner and
// manager (ical.manage). Each handler states its own roles: a method added later without @Roles would
// otherwise inherit the front desk's.
@Controller('ical/feeds')
export class IcalFeedsController {
  constructor(private readonly feeds: IcalFeedsService) {}

  @Get()
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(ICAL_MODULE, 'ical.view')
  list(): Promise<IcalFeedView[]> {
    return this.feeds.list();
  }

  /** `{ unitId, direction, channel, url? }`; exportUrl is in this response only. */
  @Post()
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

  @Post(':id/rotate')
  @HttpCode(200)
  @Roles('owner', 'manager')
  @LicensedAction(ICAL_MODULE, 'ical.manage')
  rotate(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<{ feed: IcalFeedView; exportUrl: string }> {
    return this.feeds.rotate(user, id);
  }
}
