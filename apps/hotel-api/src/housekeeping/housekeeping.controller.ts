import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { AllowApiKey, CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { HousekeepingService, type BoardRow, type TaskView } from './housekeeping.service';

// Module hotel.housekeeping. The board is read only and open to every signed-in
// role (also in safe mode); the guest names on it are not shown to housekeeping.
// Changes are owner, manager and housekeeping; `inspected` and manual tasks
// are narrower (checked in the service and by @Roles).
@Controller()
export class HousekeepingController {
  constructor(private readonly housekeeping: HousekeepingService) {}

  @Get('housekeeping/board')
  @LicensedAction('hotel.housekeeping', 'hk.view')
  board(@CurrentUser() user: AuthUser): Promise<BoardRow[]> {
    return this.housekeeping.board({ guestNames: user.role !== 'housekeeping' });
  }

  // A write automation key may set a unit's cleanliness as the front desk does (wave 1, docs/contracts/mcp-keys.md).
  @Put('units/:id/cleanliness')
  @AllowApiKey()
  @LicensedAction('hotel.housekeeping', 'hk.update')
  @Roles('owner', 'manager', 'housekeeping')
  setCleanliness(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.housekeeping.setCleanliness(id, body, user);
  }

  @Post('housekeeping/tasks')
  @AllowApiKey()
  @LicensedAction('hotel.housekeeping', 'hk.update')
  @Roles('owner', 'manager')
  createTask(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<TaskView> {
    return this.housekeeping.createTask(body, user);
  }

  @Post('housekeeping/tasks/:id/done')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction('hotel.housekeeping', 'hk.update')
  @Roles('owner', 'manager', 'housekeeping')
  done(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<TaskView> {
    return this.housekeeping.markDone(id, user);
  }
}
