import { Controller, Get, HttpCode, Query } from '@nestjs/common';
import { notFound } from './sites.service';
import { DomainsService } from './domains.service';

// Caddy's on_demand_tls `ask` (infrastructure/hub-vps/Caddyfile): before it
// requests a certificate for a Host it has not seen, it asks here. 200 only for
// a hotel domain whose DNS was verified to point at the hub; anything else 404,
// so nobody can make the hub request certificates for names that are not ours.
@Controller('internal/tls')
export class TlsAskController {
  constructor(private readonly domains: DomainsService) {}

  @Get('ask')
  @HttpCode(200)
  async ask(@Query('domain') domain: unknown): Promise<{ ok: true }> {
    if (typeof domain !== 'string' || domain.length === 0 || domain.length > 253 || !(await this.domains.verified(domain))) throw notFound();
    return { ok: true };
  }
}
