import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { asBody, isUuid, requireText, validationFailed } from '../common/input';
import { LicensedAction } from '../licensing/licensed-action';
import { AriPublisher } from './ari-publisher';
import { HUB_MODULE, HubLinkService, type HubStatus } from './hub-link.service';

// Action hub.manage (hotel.core). Pairing hands the hub this installation's
// licence and replaces the credential: owner only. The state of the link is
// also for the manager.
@Controller('hub')
@LicensedAction(HUB_MODULE, 'hub.manage')
export class HubLinkController {
  constructor(
    private readonly hub: HubLinkService,
    private readonly ari: AriPublisher,
  ) {}

  // Pairing hands out a lasting credential: never an automation key.
  @Post('pair')
  @RejectApiKey()
  @Roles('owner')
  pair(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<{ tenantSlug: string }> {
    const b = asBody(body);
    return this.hub.pair(requireText(b, 'hubUrl', 500), requireText(b, 'code', 100), user);
  }

  @Get('status')
  @Roles('owner', 'manager')
  @LicensedAction(HUB_MODULE, 'hub.view')
  status(): Promise<HubStatus> {
    return this.hub.status();
  }

  /** The rate plan sold online; its prices go to the hub with ARI. */
  @Put('online-plan')
  @Roles('owner', 'manager')
  @LicensedAction('hotel.booking_engine', 'widget.manage')
  onlinePlan(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<{ ratePlanId: string | null }> {
    const v = asBody(body).ratePlanId;
    if (v !== null && (typeof v !== 'string' || !isUuid(v))) throw validationFailed('ratePlanId');
    return this.ari.setOnlinePlan(v, user);
  }
}
