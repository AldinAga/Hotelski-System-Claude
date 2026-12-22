import { applyDecorators, type CanActivate, type ExecutionContext, Inject, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { DB, type Db } from '../db/tokens';
import { DomainError } from '../domain-error';
import { type Access, grants, TenantLicenceService } from './tenant-licence.service';

// Public routes /v1/public/:publicKey/...: the tenant is the one whose
// public_key is in the path (never a body or query field). Unknown key: 404;
// known key whose tenant is not active with the module: 403
// module_not_licensed (the public key is not a secret, preflight N13).

const MODULE_KEY = 'hub:tenant-module';
const ACCESS_KEY = 'hub:tenant-module-access';

/** The tenant the guard resolved; controllers read it with tenantOf(req). */
export type TenantRequest = Request & { tenantId: string };

export function tenantOf(req: Request): string {
  const id = (req as TenantRequest).tenantId;
  if (typeof id !== 'string') throw new Error('tenantOf: the route has no @TenantModule guard');
  return id;
}

@Injectable()
export class TenantModuleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DB) private readonly db: Db,
    private readonly licence: TenantLicenceService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const module = this.reflector.getAllAndOverride<string | undefined>(MODULE_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!module) throw new Error('TenantModuleGuard without @TenantModule(module)');
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = req.params.publicKey;
    const { rows } =
      typeof key === 'string' && key.length <= 100
        ? await this.db.execute<{ id: string }>(sql`SELECT id FROM tenant WHERE public_key = ${key}`)
        : { rows: [] };
    if (rows.length === 0) throw new DomainError('not_found', 'Nije pronađeno.', 404);
    // A route without a mark is a write: after a real expiry only routes marked 'read' stay open (fail-closed).
    // The mark is read from the method only, so a 'read' on a class never opens a method that did not ask for it.
    const access = this.reflector.get<Access | undefined>(ACCESS_KEY, ctx.getHandler()) ?? 'write';
    if (!grants(await this.licence.modules(rows[0].id), module, access)) {
      throw new DomainError('module_not_licensed', 'Ova usluga trenutno nije dostupna.', 403);
    }
    (req as TenantRequest).tenantId = rows[0].id;
    return true;
  }
}

/**
 * Resolves the tenant from :publicKey and requires `module` (e.g. 'hotel.booking_engine'). `access` 'read' marks a
 * route that only reads what exists and stays open after a real licence expiry; no mark is 'write'.
 */
export const TenantModule = (module: string, access?: Access) =>
  applyDecorators(SetMetadata(MODULE_KEY, module), ...(access ? [SetMetadata(ACCESS_KEY, access)] : []), UseGuards(TenantModuleGuard));
