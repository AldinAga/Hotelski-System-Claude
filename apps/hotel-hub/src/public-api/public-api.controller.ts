import { Body, Controller, Get, Header, HttpCode, Options, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { TenantModule, tenantOf } from '../licensing/tenant-module.guard';
import { PublicCorsGuard } from './cors.guard';
import { PublicRequestsService } from './public-requests.service';
import { RateLimiter } from './rate-limit';

// The public booking API (docs/contracts/hub-public-api.md). Guards: CORS
// (class, first), then the tenant of :publicKey with hotel.booking_engine
// (method); the rate limit counts per (req.ip, public key) once the key is known.

export const BOOKING = 'hotel.booking_engine';

// All three routes serve the booking of a new stay, so none is marked 'read': a really expired tenant gets 403 on each.
@Controller('v1/public/:publicKey')
@UseGuards(PublicCorsGuard)
export class PublicApiController {
  constructor(
    private readonly requests: PublicRequestsService,
    private readonly limiter: RateLimiter,
  ) {}

  /** CORS preflight; the guard has already answered the origin. */
  @Options(['config', 'availability', 'requests'])
  @HttpCode(204)
  preflight(): void {}

  @Get('config')
  @TenantModule(BOOKING)
  @Header('Cache-Control', 'no-store')
  config(@Req() req: Request) {
    this.limiter.hit('search', req.ip ?? '', req.params.publicKey);
    return this.requests.config(tenantOf(req));
  }

  @Get('availability')
  @TenantModule(BOOKING)
  @Header('Cache-Control', 'no-store')
  availability(@Req() req: Request, @Query() query: Record<string, unknown>) {
    this.limiter.hit('search', req.ip ?? '', req.params.publicKey);
    return this.requests.search(tenantOf(req), query);
  }

  @Post('requests')
  @TenantModule(BOOKING)
  async submit(@Req() req: Request, @Body() body: unknown, @Res() res: Response): Promise<void> {
    this.limiter.hit('submit', req.ip ?? '', req.params.publicKey);
    const written = await this.requests.submit(tenantOf(req), body);
    res.status(written.created ? 202 : 200).json(written.view);
  }
}
