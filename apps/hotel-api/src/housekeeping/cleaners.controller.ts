import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { AllowApiKey, CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { asBody, requireText } from '../common/input';
import { LicensedAction } from '../licensing/licensed-action';
import { CleanersService, type CleanerView } from './cleaners.service';

// Module hotel.housekeeping, action cleaner.manage: owner and manager only.
// The raw token is in the response of create and rotate and nowhere else, so
// those answers are never cached. The staff link is <web origin>/ciscenje/<token>.
// Links are lasting access that would outlive a revoked automation key: create, rotate and deactivate are for
// people only (@RejectApiKey).
@Controller()
@LicensedAction('hotel.housekeeping', 'cleaner.manage')
@Roles('owner', 'manager')
export class CleanersController {
  constructor(private readonly cleaners: CleanersService) {}

  @Post('cleaners')
  @RejectApiKey()
  @Header('Cache-Control', 'no-store')
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const name = requireText(asBody(body), 'name', 100);
    const { id, token } = await this.cleaners.create(name, user);
    return { id, name, token, path: `/ciscenje/${token}` };
  }

  // Reading the list stays after expiry (cleaner.view in SAFE_MODE_ALLOWED); every other route here is cleaner.manage.
  @Get('cleaners')
  @LicensedAction('hotel.housekeeping', 'cleaner.view')
  list(): Promise<CleanerView[]> {
    return this.cleaners.list();
  }

  // Rotating and deactivating only cut access (the old link stops working), so they stay after a real expiry.
  @Post('cleaners/:id/rotate')
  @RejectApiKey()
  @LicensedAction('hotel.housekeeping', 'cleaner.link.revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async rotate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const { token } = await this.cleaners.rotate(id, user);
    return { id, token, path: `/ciscenje/${token}` };
  }

  @Post('cleaners/:id/deactivate')
  @RejectApiKey()
  @LicensedAction('hotel.housekeeping', 'cleaner.link.revoke')
  @HttpCode(200)
  deactivate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.cleaners.deactivate(id, user);
  }

  // Assigning an open task to a cleaner changes no link or token (wave 2, docs/contracts/mcp-keys.md).
  @Post('housekeeping/tasks/:id/assign')
  @AllowApiKey()
  @HttpCode(200)
  assign(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const cleanerId = asBody(body).cleanerId;
    return this.cleaners.assignTask(id, typeof cleanerId === 'string' ? cleanerId : '', user);
  }
}
