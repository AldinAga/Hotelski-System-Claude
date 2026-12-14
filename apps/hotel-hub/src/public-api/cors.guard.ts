import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { DB, type Db } from '../db/tokens';
import { DomainError } from '../domain-error';

// CORS of /v1/public/:publicKey/* (src/http.ts leaves these routes without its
// Origin rule). A browser request is allowed from (preflight N13):
//  - the tenant's allowedOrigins (settings.public),
//  - https://<tenant.domain> once the domain is verified (Task 11),
//  - the origin of HUB_PUBLIC_URL (booking page /b/<key> and sites on /_t/<slug>).
// Anything else is 403 origin_refused, and the preflight carries no
// Access-Control-Allow-Origin. A request without Origin is not a browser's
// (curl, a hotel's server): it passes; the rate limit and Turnstile still apply.
// An allowed origin gets its headers before the route runs, so the browser can
// read a later 4xx body too.
//
// Runs before @TenantModule (class guard before method guard): an unknown key
// is 404 here with the same body the module guard gives.

export function originOf(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  try {
    return new URL(v).origin;
  } catch {
    return null;
  }
}

export const notFound = () => new DomainError('not_found', 'Nije pronađeno.', 404);

@Injectable()
export class PublicCorsGuard implements CanActivate {
  /** Read once from the environment; the e2e spec sets it before the app starts. */
  readonly platformOrigin = originOf(process.env.HUB_PUBLIC_URL);

  constructor(@Inject(DB) private readonly db: Db) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const key = req.params.publicKey;
    const { rows } =
      typeof key === 'string' && key.length <= 100
        ? await this.db.execute<{ domain: string | null; verified: boolean; origins: string[] | null }>(sql`
            SELECT t.domain, t.domain_verified_at IS NOT NULL AS verified, s.payload->'allowedOrigins' AS origins
              FROM tenant t LEFT JOIN tenant_settings s ON s.tenant_id = t.id
             WHERE t.public_key = ${key}`)
        : { rows: [] };
    if (rows.length === 0) throw notFound();

    const origin = req.headers.origin;
    const preflight = req.method === 'OPTIONS';
    if (origin === undefined && !preflight) return true;
    const t = rows[0];
    const allowed = new Set<string>(t.origins ?? []);
    if (t.verified && t.domain) allowed.add(`https://${t.domain}`);
    if (this.platformOrigin) allowed.add(this.platformOrigin);
    if (typeof origin !== 'string' || !allowed.has(origin)) {
      throw new DomainError('origin_refused', 'Zahtev je poslat sa druge adrese i odbijen je.', 403);
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (preflight) {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    return true;
  }
}
