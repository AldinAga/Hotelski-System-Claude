import { Body, Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { Unlicensed } from '../licensing/licensed-action';
import { MaintenanceService, type IssueView } from './maintenance.service';

// MUTATION (temporary): no licence gate and no role check on any route.
@Controller('maintenance/issues')
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get()
  @Unlicensed()
  list(): Promise<IssueView[]> {
    return this.maintenance.list();
  }

  @Post()
  @Unlicensed()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown, @Res() res: Response): Promise<void> {
    const written = await this.maintenance.create(body, user);
    res.status(written.created ? 201 : 200).json(written.view);
  }

  @Post(':id/status')
  @HttpCode(200)
  @Unlicensed()
  setStatus(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<IssueView> {
    return this.maintenance.setStatus(id, body, user);
  }
}
