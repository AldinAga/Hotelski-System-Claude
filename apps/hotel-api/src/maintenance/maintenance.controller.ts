import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AllowApiKey, CurrentUser, Roles, type AuthRequest } from '../auth/auth.guard';
import { refuseKeyFields } from '../auth/api-key-fields';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { MAINTENANCE_MODULE, MaintenanceService, type IssueView } from './maintenance.service';

// Module hotel.maintenance. The list is open to every signed-in role (also in
// safe mode). Any role may report an issue; only owner and manager change its status.
@Controller('maintenance/issues')
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get()
  @LicensedAction(MAINTENANCE_MODULE, 'maint.view')
  list(): Promise<IssueView[]> {
    return this.maintenance.list();
  }

  @Post()
  @AllowApiKey()
  @LicensedAction(MAINTENANCE_MODULE, 'maint.manage')
  @Roles('owner', 'manager', 'receptionist', 'housekeeping')
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown, @Res() res: Response): Promise<void> {
    const written = await this.maintenance.create(body, user);
    res.status(written.created ? 201 : 200).json(written.view);
  }

  @Post(':id/status')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction(MAINTENANCE_MODULE, 'maint.manage')
  @Roles('owner', 'manager')
  setStatus(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest): Promise<IssueView> {
    // `resolved` also removes the unit's block, which a person may have made: closed to a key (open and in_progress work).
    if (typeof body === 'object' && body !== null && (body as { status?: unknown }).status === 'resolved') refuseKeyFields(req, body, ['status']);
    return this.maintenance.setStatus(id, body, user);
  }
}
