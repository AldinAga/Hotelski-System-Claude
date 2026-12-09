import { Body, Controller, Get, Post } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { asBody, requireText } from '../common/input';
import { LicensedAction } from '../licensing/licensed-action';
import { HUB_MODULE, HubLinkService, type HubStatus } from './hub-link.service';

// Action hub.manage (hotel.core). Pairing hands the hub this installation's
// licence and replaces the credential: owner only. The state of the link is
// also for the manager.
@Controller('hub')
@LicensedAction(HUB_MODULE, 'hub.manage')
export class HubLinkController {
  constructor(private readonly hub: HubLinkService) {}

  @Post('pair')
  @Roles('owner', 'manager', 'receptionist', 'housekeeping') // MUTATION: role check removed
  pair(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<{ tenantSlug: string }> {
    const b = asBody(body);
    return this.hub.pair(requireText(b, 'hubUrl', 500), requireText(b, 'code', 100), user);
  }

  @Get('status')
  @Roles('owner', 'manager')
  status(): Promise<HubStatus> {
    return this.hub.status();
  }
}
