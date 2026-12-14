import { Body, Controller, Get, Header, HttpCode, Injectable, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '../domain-error';
import { PortalService, type PortalView } from './portal.service';

/** Requests per minute and client address: reading the portal, and sending the check-in. */
export const PORTAL_VIEWS_PER_MINUTE = 120;
export const PORTAL_SUBMITS_PER_MINUTE = 10;

/**
 * shortcut: counted in the memory of the one hub process, per req.ip (only
 * HUB_TRUSTED_PROXY may set it through X-Forwarded-For, src/http.ts); moves to
 * Redis when the hub runs more than one instance (plan R8). The token has 256
 * bits, so the limit is against load, not against guessing.
 */
@Injectable()
export class PortalRateLimit {
  private readonly windows = new Map<string, { count: number; until: number }>();
  /** The clock; the e2e spec moves it. */
  now: () => number = Date.now;

  take(kind: 'view' | 'submit', ip: string | undefined, limit: number): void {
    const now = this.now();
    if (this.windows.size > 10_000) for (const [k, w] of this.windows) if (w.until <= now) this.windows.delete(k);
    const key = `${kind}:${ip ?? '?'}`;
    const w = this.windows.get(key);
    if (!w || w.until <= now) {
      this.windows.set(key, { count: 1, until: now + 60_000 });
      return;
    }
    w.count += 1;
    if (w.count > limit) throw new DomainError('rate_limited', 'Previše zahteva. Pokušajte ponovo za minut.', 429);
  }

  clear(): void {
    this.windows.clear();
  }
}

// The guest's routes. No session: the token in the path is the proof, and the
// answer is never cached (it names a reservation).
@Controller('v1/portal/:token')
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly limit: PortalRateLimit,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Req() req: Request, @Param('token') token: string): Promise<PortalView> {
    this.limit.take('view', req.ip, PORTAL_VIEWS_PER_MINUTE);
    return this.portal.view(token);
  }

  @Post('checkin')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  checkin(@Req() req: Request, @Param('token') token: string, @Body() body: unknown): Promise<{ submittedAt: string }> {
    this.limit.take('submit', req.ip, PORTAL_SUBMITS_PER_MINUTE);
    return this.portal.checkin(token, body);
  }
}
