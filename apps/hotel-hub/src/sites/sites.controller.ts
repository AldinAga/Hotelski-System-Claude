import { Controller, Get, Headers, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { internalTokenOk, notFound, type ResolvedSite, SitesService, siteKeyOf, unauthorized } from './sites.service';

// What hotel-hub-web asks to serve a site (plan Task 11). Only hotel-hub-web
// calls these, with HUB_INTERNAL_TOKEN; the site is named by the visitor's Host
// (a verified domain), the /_t/<slug> path or the booking page's public key.
@Controller('v1/sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get('resolve')
  resolve(@Headers('authorization') authorization: string | undefined, @Query() query: Record<string, unknown>): Promise<ResolvedSite> {
    if (!internalTokenOk(authorization)) throw unauthorized();
    const key = siteKeyOf(query);
    if (!key) throw notFound();
    return this.sites.resolve(key);
  }

  @Get('media/:sha256')
  async media(
    @Headers('authorization') authorization: string | undefined,
    @Param('sha256') sha: string,
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    if (!internalTokenOk(authorization)) throw unauthorized();
    const key = siteKeyOf(query);
    if (!key || 'publicKey' in key) throw notFound();
    const { type, data } = await this.sites.media(key, sha);
    res.status(200).type(type).set('x-content-type-options', 'nosniff').send(data);
  }
}
