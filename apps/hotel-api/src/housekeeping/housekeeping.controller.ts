import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { CurrentUser } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { Unlicensed } from '../licensing/licensed-action';
import { HousekeepingService, type BoardRow, type TaskView } from './housekeeping.service';

// MUTATION (to be reverted): no licence check, no role restriction.
@Controller()
export class HousekeepingController {
  constructor(private readonly housekeeping: HousekeepingService) {}

  @Get('housekeeping/board')
  @Unlicensed()
  board(@CurrentUser() user: AuthUser): Promise<BoardRow[]> {
    return this.housekeeping.board({ guestNames: user.role !== 'housekeeping' });
  }

  @Put('units/:id/cleanliness')
  @Unlicensed()
  setCleanliness(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.housekeeping.setCleanliness(id, body, user);
  }

  @Post('housekeeping/tasks')
  @Unlicensed()
  createTask(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<TaskView> {
    return this.housekeeping.createTask(body, user);
  }

  @Post('housekeeping/tasks/:id/done')
  @HttpCode(200)
  @Unlicensed()
  done(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<TaskView> {
    return this.housekeeping.markDone(id, user);
  }
}
