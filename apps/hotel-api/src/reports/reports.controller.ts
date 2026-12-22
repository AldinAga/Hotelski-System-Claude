import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import {
  ReportsService,
  type DailyRow,
  type OccupancyReport,
  type RevenueReport,
  type TouristTaxReport,
} from './reports.service';

// The report routes (plan 2026-12-23-izvestaji.md, O6). Every method carries its own @Roles and
// @LicensedAction, no class default: a forgotten annotation must not inherit wider access.
// Money is seen by the owner and the manager only: for the receptionist the service builds the answer
// without the amount fields. The actions report.* are read only and work after the licence expires
// (SAFE_MODE_ALLOWED); the module is still checked.

/** Who may see amounts (money): decided here from the role, the service never reads the role. */
const sees = (user: AuthUser) => user.role === 'owner' || user.role === 'manager';

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('occupancy')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction('hotel.core', 'report.occupancy')
  occupancy(@Query('from') from: unknown, @Query('to') to: unknown): Promise<OccupancyReport> {
    return this.reports.occupancy(from, to);
  }

  @Get('revenue')
  @Roles('owner', 'manager')
  @LicensedAction('hotel.folio', 'report.revenue')
  revenue(@Query('from') from: unknown, @Query('to') to: unknown, @Query('granularity') granularity: unknown): Promise<RevenueReport> {
    return this.reports.revenue(from, to, granularity);
  }

  @Get('tourist-tax')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction('hotel.folio', 'report.tax')
  touristTax(
    @CurrentUser() user: AuthUser,
    @Query('from') from: unknown,
    @Query('to') to: unknown,
    @Query('granularity') granularity: unknown,
  ): Promise<TouristTaxReport> {
    return this.reports.touristTax(from, to, granularity, sees(user));
  }

  @Get('daily')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction('hotel.folio', 'business_day.view')
  daily(@CurrentUser() user: AuthUser, @Query('from') from: unknown, @Query('to') to: unknown): Promise<DailyRow[]> {
    return this.reports.daily(from, to, sees(user));
  }
}
