import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { WEBSITE_MODULE } from '../gallery/gallery.service';
import { LicensedAction } from '../licensing/licensed-action';
import { SitePublishService, type SiteVersions } from './site-publish.service';

// Module hotel.website: owner and manager publish and roll back; every
// signed-in role sees the version history.
@Controller('site')
export class SitePublishController {
  constructor(private readonly publishing: SitePublishService) {}

  @Post('publish')
  @HttpCode(200)
  @LicensedAction(WEBSITE_MODULE, 'site.publish')
  @Roles('owner', 'manager')
  publish(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<{ version: number }> {
    return this.publishing.publish(body, user);
  }

  @Post('rollback')
  @HttpCode(200)
  @LicensedAction(WEBSITE_MODULE, 'site.publish')
  @Roles('owner', 'manager')
  rollback(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<{ version: number }> {
    return this.publishing.rollback(body, user);
  }

  @Get('versions')
  @LicensedAction(WEBSITE_MODULE, 'site.view')
  versions(): Promise<SiteVersions> {
    return this.publishing.versions();
  }
}
