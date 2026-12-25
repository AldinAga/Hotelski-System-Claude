import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import type { SitePackage } from '@hotel/hub-protocol';
import { AllowApiKey, CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { validationFailed } from '../common/input';
import { WEBSITE_MODULE } from '../gallery/gallery.service';
import { LicensedAction } from '../licensing/licensed-action';
import { SiteContentService, type SiteView } from './site-content.service';

// Module hotel.website. Every signed-in role reads the site and its preview
// (also in safe mode); owner and manager change it. Every change answers with
// the whole site, so the editor always holds the current version. A write
// automation key may edit the draft: new pages, pages and their blocks. The
// settings stay closed to keys (their domain goes to the hub's booking widget
// at once, without publishing), and so do deleting a page, publishing and
// rolling back (wave 1, docs/contracts/mcp-keys.md).
@Controller('site')
export class SiteContentController {
  constructor(private readonly site: SiteContentService) {}

  @Get()
  @LicensedAction(WEBSITE_MODULE, 'site.view')
  get(): Promise<SiteView> {
    return this.site.get();
  }

  /** The package the hub would get now; `lang`, when given, must be one of its languages (the licence may cut them). */
  @Get('preview-package')
  @LicensedAction(WEBSITE_MODULE, 'site.view')
  async preview(@Query('lang') lang: unknown): Promise<SitePackage> {
    const pkg = await this.site.buildPackage();
    if (lang !== undefined && (typeof lang !== 'string' || !pkg.languages.includes(lang))) throw validationFailed('lang');
    return pkg;
  }

  @Put('settings')
  @LicensedAction(WEBSITE_MODULE, 'site.edit')
  @Roles('owner', 'manager')
  updateSettings(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<SiteView> {
    return this.site.updateSettings(body, user);
  }

  @Post('pages')
  @AllowApiKey()
  @LicensedAction(WEBSITE_MODULE, 'site.edit')
  @Roles('owner', 'manager')
  createPage(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<SiteView> {
    return this.site.createPage(body, user);
  }

  @Put('pages/:id')
  @AllowApiKey()
  @LicensedAction(WEBSITE_MODULE, 'site.edit')
  @Roles('owner', 'manager')
  updatePage(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<SiteView> {
    return this.site.updatePage(id, body, user);
  }

  @Delete('pages/:id')
  @LicensedAction(WEBSITE_MODULE, 'site.edit')
  @Roles('owner', 'manager')
  deletePage(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<SiteView> {
    return this.site.deletePage(id, user);
  }

  /** Body: `{ version, blocks }`, the whole list of the page in order; 409 version_conflict from a stale version. */
  @Put('pages/:id/blocks')
  @AllowApiKey()
  @LicensedAction(WEBSITE_MODULE, 'site.edit')
  @Roles('owner', 'manager')
  replaceBlocks(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<SiteView> {
    return this.site.replaceBlocks(id, body, user);
  }
}
