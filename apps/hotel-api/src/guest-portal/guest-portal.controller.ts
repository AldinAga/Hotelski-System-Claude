import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { GUEST_PORTAL, GuestPortalService, type OnlineCheckinView, type PortalLinkView, type PortalSettings } from './guest-portal.service';

// Module hotel.guest_portal. The front desk (owner, manager, receptionist)
// sends the portal link and reads and applies the online check-in;
// housekeeping does none of it. Reading works in safe mode (portal.view).
@Controller('reservations/:id')
@Roles('owner', 'manager', 'receptionist')
export class GuestPortalController {
  constructor(private readonly portal: GuestPortalService) {}

  /** `{ key }`: a new portal link, sent to the holder's e-mail; the same key again answers with the same link. */
  // A link is a lasting access that would outlive a revoked automation key: people only.
  @Post('portal-link')
  @RejectApiKey()
  @HttpCode(200)
  @LicensedAction(GUEST_PORTAL, 'portal.manage')
  createLink(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<PortalLinkView> {
    return this.portal.createLink(id, body, user);
  }

  @Get('online-checkin')
  @LicensedAction(GUEST_PORTAL, 'portal.view')
  view(@Param('id') id: string): Promise<OnlineCheckinView> {
    return this.portal.view(id);
  }

  @Post('online-checkin/apply')
  @HttpCode(200)
  @LicensedAction(GUEST_PORTAL, 'portal.manage')
  apply(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<OnlineCheckinView> {
    return this.portal.apply(id, user);
  }
}

/** The guide and the house rules the portal shows (owner and manager). */
@Controller('settings/portal')
@Roles('owner', 'manager')
export class PortalSettingsController {
  constructor(private readonly portal: GuestPortalService) {}

  @Get()
  @LicensedAction(GUEST_PORTAL, 'portal.view')
  get(): Promise<PortalSettings> {
    return this.portal.settings();
  }

  @Put()
  @LicensedAction(GUEST_PORTAL, 'portal.manage')
  update(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<PortalSettings> {
    return this.portal.updateSettings(body, user);
  }
}
