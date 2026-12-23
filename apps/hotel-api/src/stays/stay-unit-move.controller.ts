import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { StayUnitMoveService, type MoveUnitResult } from './stay-unit-move.service';

// Moving an in-house guest to another unit of the same type, hotel.core, for the front desk.
// reservation.update, so safe mode and hard_lock block it (nothing is moved after expiry).

@Controller('stays')
@Roles('owner', 'manager', 'receptionist')
export class StayUnitMoveController {
  constructor(private readonly moves: StayUnitMoveService) {}

  @Post(':id/move-unit')
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.update')
  move(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<MoveUnitResult> {
    return this.moves.move(id, body, actor);
  }
}
