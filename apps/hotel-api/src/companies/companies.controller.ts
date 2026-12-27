import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { AllowApiKey, CurrentUser, Roles, type AuthRequest } from '../auth/auth.guard';
import { refuseKeyFields } from '../auth/api-key-fields';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { B2B_MODULE, CompaniesService, type CompanyView } from './companies.service';

// Module hotel.b2b. The front desk reads companies (to pick one on a
// reservation); owner and manager change them. company.view works in safe mode.
// Invoice settings (SEF, payment terms): a write key may not send them (wave 2, docs/contracts/mcp-keys.md).
export const KEY_CLOSED_COMPANY_FIELDS = ['sefEnabled', 'paymentTermsDays'] as const;

@Controller('companies')
@Roles('owner', 'manager', 'receptionist')
export class CompaniesController {
  constructor(private readonly companies: CompaniesService) {}

  @Get()
  @LicensedAction(B2B_MODULE, 'company.view')
  list(): Promise<CompanyView[]> {
    return this.companies.list();
  }

  @Get(':id')
  @LicensedAction(B2B_MODULE, 'company.view')
  get(@Param('id') id: string): Promise<CompanyView> {
    return this.companies.get(id);
  }

  @Post()
  @AllowApiKey()
  @LicensedAction(B2B_MODULE, 'company.manage')
  @Roles('owner', 'manager')
  create(@CurrentUser() user: AuthUser, @Body() body: unknown, @Req() req: AuthRequest): Promise<CompanyView> {
    refuseKeyFields(req, body, KEY_CLOSED_COMPANY_FIELDS);
    return this.companies.create(body, user);
  }

  @Put(':id')
  @AllowApiKey()
  @LicensedAction(B2B_MODULE, 'company.manage')
  @Roles('owner', 'manager')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest): Promise<CompanyView> {
    refuseKeyFields(req, body, KEY_CLOSED_COMPANY_FIELDS);
    return this.companies.update(id, body, user, !!req.apiKey);
  }

  @Post(':id/deactivate')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction(B2B_MODULE, 'company.manage')
  @Roles('owner', 'manager')
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<CompanyView> {
    return this.companies.deactivate(id, user);
  }
}
