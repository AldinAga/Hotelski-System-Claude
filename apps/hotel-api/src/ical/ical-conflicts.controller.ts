import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { AllowApiKey, CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { IcalConflictsService, type IcalConflictView } from './ical-conflicts.service';
import { ICAL_MODULE } from './ical-feeds.service';

// The front desk's list of iCal conflicts (phase 4i, Task 9). Reading is ical.view (also in safe mode);
// closing "Otkazano na kanalu?" is a front-desk decision on a converted reservation, so it is
// ical.convert (owner, manager, receptionist; not in safe mode). Each handler states its own roles.
@Controller('ical/conflicts')
export class IcalConflictsController {
  constructor(private readonly conflicts: IcalConflictsService) {}

  /** `?status=open` (the default): the open conflicts, oldest night first. */
  @Get()
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(ICAL_MODULE, 'ical.view')
  list(@Query('status') status: unknown): Promise<IcalConflictView[]> {
    return this.conflicts.list(status);
  }

  /** Only cancelled_on_channel: 204; 409 ical_conflict_automatic for the kinds the sync closes itself. */
  @Post(':id/resolve')
  @AllowApiKey()
  @HttpCode(204)
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(ICAL_MODULE, 'ical.convert')
  resolve(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<void> {
    return this.conflicts.resolve(user, id);
  }
}
