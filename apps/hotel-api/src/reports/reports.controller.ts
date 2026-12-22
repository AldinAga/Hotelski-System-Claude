import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { validationFailed } from '../common/input';
import { LicensedAction } from '../licensing/licensed-action';
import { dailyCsv, occupancyCsv, revenueCsv, touristTaxCsv } from './report-csv';
import { reportRange } from './report-range';
import {
  ReportsService,
  type DailyRow,
  type OccupancyReport,
  type RevenueReport,
  type TouristTaxReport,
} from './reports.service';

// The report routes (plan 2026-12-23-izvestaji.md, O6, O7). Every method carries its own @Roles and
// @LicensedAction, no class default: a forgotten annotation must not inherit wider access. The CSV is
// the same method with ?format=csv, never a route of its own, so it cannot be less guarded than the JSON.
// Money is seen by the owner and the manager only: for the receptionist the service builds the answer
// without the amount fields. The actions report.* are read only and work after the licence expires
// (SAFE_MODE_ALLOWED); the module is still checked.

/** Who may see amounts (money): decided here from the role, the service never reads the role. */
const sees = (user: AuthUser) => user.role === 'owner' || user.role === 'manager';

/** ?format=: absent or json is the JSON answer, csv the file; anything else is 422. */
function wantsCsv(format: unknown): boolean {
  if (format === undefined || format === 'json') return false;
  if (format === 'csv') return true;
  throw validationFailed('format');
}

/**
 * Money and guest counts must not stay in a shared or browser cache, and the answer depends on the session
 * (the role decides the amounts), so a cache may not serve one cookie's answer to another.
 */
function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Cookie');
}

/** The CSV as a download; dates in the name were checked as YYYY-MM-DD by reportRange. */
function download(res: Response, what: 'popunjenost' | 'prihod' | 'taksa' | 'dani', from: string, to: string, body: string): string {
  res.type('text/csv; charset=utf-8');
  noStore(res);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="izvestaj-${what}-${from}_${to}.csv"`);
  return body;
}

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('occupancy')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction('hotel.core', 'report.occupancy')
  async occupancy(
    @Query('from') from: unknown,
    @Query('to') to: unknown,
    @Query('format') format: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OccupancyReport | string> {
    const csv = wantsCsv(format);
    noStore(res);
    const report = await this.reports.occupancy(from, to);
    return csv ? download(res, 'popunjenost', report.from, report.to, occupancyCsv(report)) : report;
  }

  @Get('revenue')
  @Roles('owner', 'manager')
  @LicensedAction('hotel.folio', 'report.revenue')
  async revenue(
    @Query('from') from: unknown,
    @Query('to') to: unknown,
    @Query('granularity') granularity: unknown,
    @Query('format') format: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RevenueReport | string> {
    const csv = wantsCsv(format);
    noStore(res);
    const report = await this.reports.revenue(from, to, granularity);
    return csv ? download(res, 'prihod', report.from, report.to, revenueCsv(report)) : report;
  }

  @Get('tourist-tax')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction('hotel.folio', 'report.tax')
  async touristTax(
    @CurrentUser() user: AuthUser,
    @Query('from') from: unknown,
    @Query('to') to: unknown,
    @Query('granularity') granularity: unknown,
    @Query('format') format: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TouristTaxReport | string> {
    const csv = wantsCsv(format);
    noStore(res);
    const report = await this.reports.touristTax(from, to, granularity, sees(user));
    return csv ? download(res, 'taksa', report.from, report.to, touristTaxCsv(report)) : report;
  }

  @Get('daily')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction('hotel.folio', 'business_day.view')
  async daily(
    @CurrentUser() user: AuthUser,
    @Query('from') from: unknown,
    @Query('to') to: unknown,
    @Query('format') format: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DailyRow[] | string> {
    const csv = wantsCsv(format);
    noStore(res);
    const rows = await this.reports.daily(from, to, sees(user));
    if (!csv) return rows;
    const range = reportRange(from, to);
    return download(res, 'dani', range.from, range.to, dailyCsv(rows, sees(user)));
  }
}
