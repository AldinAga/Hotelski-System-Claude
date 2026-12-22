import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { asBody } from '../common/input';
import { noStore } from '../common/no-store';
import { LicensedAction } from '../licensing/licensed-action';
import {
  NightAuditService,
  closeResultFor,
  type ClosedDaySummaryView,
  type ClosedDayView,
  type CloseResultView,
} from './night-audit.service';

// The night audit routes, hotel.folio, for the front desk (receptionist,
// manager, owner). Closing the day works in safe mode (Ruling 5:
// business_day.close is in SAFE_MODE_ALLOWED), and so does reading closed days.
// A close of a day that is already closed answers 200 with its stored report.
// Amounts (revenue, charges by kind, payments by method, the charge of a no-show) are for the owner
// and the manager only: for the receptionist those keys are absent from every answer, the close included.
// The role comes from the session (CurrentUser), never from a query value.

const sees = (user: AuthUser) => user.role === 'owner' || user.role === 'manager';

@Controller()
@Roles('owner', 'manager', 'receptionist')
export class NightAuditController {
  constructor(private readonly audit: NightAuditService) {}

  @Post('business-day/close')
  @HttpCode(200)
  @LicensedAction('hotel.folio', 'business_day.close')
  async close(
    @CurrentUser() actor: AuthUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CloseResultView> {
    noStore(res);
    return closeResultFor(await this.audit.close(asBody(body).day, actor, 'manual'), sees(actor));
  }

  @Get('business-days')
  @LicensedAction('hotel.folio', 'business_day.view')
  list(
    @CurrentUser() user: AuthUser,
    @Query('from') from: unknown,
    @Query('to') to: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ClosedDaySummaryView[]> {
    noStore(res);
    return this.audit.list(from, to, sees(user));
  }

  @Get('business-days/:day')
  @LicensedAction('hotel.folio', 'business_day.view')
  get(@CurrentUser() user: AuthUser, @Param('day') day: string, @Res({ passthrough: true }) res: Response): Promise<ClosedDayView> {
    noStore(res);
    return this.audit.get(day, sees(user));
  }
}
