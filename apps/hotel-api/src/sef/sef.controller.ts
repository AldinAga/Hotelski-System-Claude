import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { B2B_MODULE } from '../companies/companies.service';
import { LicensedAction } from '../licensing/licensed-action';
import { SefService, type SefSubmissionView } from './sef.service';

// Module hotel.b2b. Submitting is for the owner and the manager (sef.submit,
// blocked in safe mode); the status is read with company.view, which works in safe mode.
// Fiscal: never an automation key, reading included (docs/contracts/mcp-keys.md).
@Controller('documents')
@RejectApiKey()
export class SefController {
  constructor(private readonly sef: SefService) {}

  @Post(':id/sef')
  @HttpCode(200)
  @Roles('owner', 'manager')
  @LicensedAction(B2B_MODULE, 'sef.submit')
  submit(@CurrentUser() actor: AuthUser, @Param('id') id: string): Promise<SefSubmissionView> {
    return this.sef.submit(id, actor);
  }

  @Get(':id/sef')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(B2B_MODULE, 'company.view')
  status(@Param('id') id: string): Promise<SefSubmissionView> {
    return this.sef.get(id);
  }
}
