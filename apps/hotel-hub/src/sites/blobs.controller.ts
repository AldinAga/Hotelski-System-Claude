import { Body, Controller, Headers, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '../domain-error';
import { TenantLicenceService } from '../licensing/tenant-licence.service';
import { TenantsService } from '../tenants/tenants.service';
import { SitesService, unauthorized } from './sites.service';

// Image uploads from an installation, before its site.publish (plan Task 11).
// The tenant is the one of the credential in `Authorization: Bearer`; an
// unknown and a revoked credential get the same 401.
@Controller('v1/sync/blobs')
export class BlobsController {
  constructor(
    private readonly tenants: TenantsService,
    private readonly sites: SitesService,
    private readonly licence: TenantLicenceService,
  ) {}

  private async tenantOf(authorization: string | undefined): Promise<string> {
    const m = /^Bearer (\S+)$/.exec(authorization ?? '');
    const installation = m ? await this.tenants.authenticate(m[1]) : null;
    if (!installation) throw unauthorized();
    // The credential only names the tenant; like the other licensed routes, it must also be `active` (with the holds). Both routes write, so a really expired tenant is refused too.
    if ((await this.licence.modules(installation.tenantId)).status !== 'active') {
      throw new DomainError('module_not_licensed', 'Ova usluga trenutno nije dostupna.', 403);
    }
    return installation.tenantId;
  }

  @Post('missing')
  @HttpCode(200)
  async missing(@Headers('authorization') authorization: string | undefined, @Body() body: unknown): Promise<{ missing: string[] }> {
    return this.sites.missing(await this.tenantOf(authorization), body);
  }

  @Put(':sha256')
  @HttpCode(204)
  async put(@Headers('authorization') authorization: string | undefined, @Param('sha256') sha: string, @Req() req: Request): Promise<void> {
    await this.sites.storeBlob(await this.tenantOf(authorization), sha, req.body);
  }
}
