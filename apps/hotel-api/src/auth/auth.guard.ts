import {
  createParamDecorator,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { DomainError } from '../common/domain-error';
import type { McpKeyScope, UserRole } from '../db/schema';
import { MCP_KEY_PREFIX, McpKeysService } from './mcp-keys.service';
import { SESSION_COOKIE, SessionsService, type AuthUser } from './sessions.service';

export const IS_PUBLIC = 'hotel:public';
export const ROLES = 'hotel:roles';
export const REJECT_API_KEY = 'hotel:reject-api-key';
export const ALLOW_API_KEY = 'hotel:allow-api-key';

/**
 * For a signed-in person only: an automation key (Bearer mk_...) gets 403 api_key_rejected, whatever its scope,
 * the method, or @AllowApiKey. Sign-in, users, setup, licence, the keys themselves, fiscal routes and every route
 * that issues a lasting access (links, devices, tokens) carry it (docs/contracts/mcp-keys.md).
 */
export function RejectApiKey(): MethodDecorator & ClassDecorator {
  return SetMetadata(REJECT_API_KEY, true);
}

/**
 * A write-scope automation key may call this route although it changes data. Closed by default: a
 * POST/PUT/PATCH/DELETE without it is 403 api_key_write_closed for every key, so a route added tomorrow is
 * out of reach for automation until someone decides otherwise. The list is pinned in test/mcp-keys.e2e-spec.ts.
 */
export function AllowApiKey(): MethodDecorator & ClassDecorator {
  return SetMetadata(ALLOW_API_KEY, true);
}

/** Methods a read-scope key may use; every other method changes data. */
export const API_KEY_READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The route needs no signed-in user (health, login, first-run setup). Says nothing about the licence. */
export function Public(): MethodDecorator & ClassDecorator {
  return SetMetadata(IS_PUBLIC, true);
}

/** Only users with one of these roles pass; others get 403 forbidden_role. */
export function Roles(...roles: UserRole[]): MethodDecorator & ClassDecorator {
  if (roles.length === 0) throw new Error('Roles needs at least one role');
  return SetMetadata(ROLES, roles);
}

/** `apiKey` is set only when an automation key, not a session, signed the request in. */
export type AuthRequest = Request & { user?: AuthUser; apiKey?: { id: string; scope: McpKeyScope; keyPrefix: string } };

/** The signed-in user; only on routes that are not @Public. */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const user = ctx.switchToHttp().getRequest<AuthRequest>().user;
  if (!user) throw new Error('CurrentUser used on a route without AuthGuard');
  return user;
});

/** The value of one cookie from a Cookie header, or null. No cookie-parser needed. */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** The automation key of an "Authorization: Bearer mk_..." header, or null; any other bearer is ignored, as before. */
export function bearerApiKey(header: string | undefined): string | null {
  if (!header?.startsWith('Bearer ')) return null;
  const value = header.slice('Bearer '.length).trim();
  return value.startsWith(MCP_KEY_PREFIX) ? value : null;
}

/** The handler and its controller, in the order Reflector reads metadata. */
type Targets = [ReturnType<ExecutionContext['getHandler']>, ReturnType<ExecutionContext['getClass']>];

function sessionRequired(): DomainError {
  return new DomainError('session_required', 'Prijavite se da biste nastavili.', 401);
}

/**
 * Global (APP_GUARD), registered before LicenceGuard in AppModule so a request
 * without a session is 401 whatever the licence says. Fails closed: every
 * route needs a live session unless it is @Public. @Roles is checked here,
 * after the session, so an anonymous caller learns nothing about roles.
 *
 * An "Authorization: Bearer mk_..." header takes the automation key path instead, also on @Public routes, and
 * the cookie is then not read: a key never becomes a session and a session never becomes a key.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
    private readonly keys: McpKeysService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets: Targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, targets) === true;
    const req = context.switchToHttp().getRequest<AuthRequest>();

    const key = bearerApiKey(req.headers.authorization);
    if (key !== null) return this.byApiKey(req, key, targets, isPublic);
    if (isPublic) return true;

    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    const user = token ? await this.sessions.authenticate(token) : null;
    if (!user) throw sessionRequired();
    req.user = user;
    this.checkRoles(user, targets);
    return true;
  }

  /**
   * The key's owner acts, inside the key's property, with the owner's role, and the same LicenceGuard and @Roles
   * follow. Order: a @RejectApiKey route refuses any key before it is looked up; an invalid key is the same 401
   * as a bad session; a read key may only read; a write key may change only routes marked @AllowApiKey. On a
   * @Public route a valid key attaches nothing (the route works as it does without one).
   */
  private async byApiKey(req: AuthRequest, key: string, targets: Targets, isPublic: boolean): Promise<boolean> {
    const marked = (name: string) => this.reflector.getAllAndOverride<boolean | undefined>(name, targets) === true;
    if (marked(REJECT_API_KEY)) {
      throw new DomainError('api_key_rejected', 'Ova radnja je dostupna samo prijavljenoj osobi, ne ključu za automatizaciju.', 403);
    }
    const principal = await this.keys.authenticate(key);
    if (!principal) throw sessionRequired();
    if (!API_KEY_READ_METHODS.has(req.method)) {
      if (principal.scope === 'read') {
        throw new DomainError('api_key_read_only', 'Ovaj ključ za automatizaciju sme samo da čita.', 403);
      }
      if (!marked(ALLOW_API_KEY)) {
        throw new DomainError('api_key_write_closed', 'Ključ za automatizaciju ne sme da menja podatke na ovoj ruti.', 403);
      }
    }
    if (isPublic) return true;
    req.user = principal.user;
    // AuditService reads keyPrefix from the request (common/request-context.ts) to mark what the key changes.
    req.apiKey = { id: principal.keyId, scope: principal.scope, keyPrefix: principal.keyPrefix };
    this.checkRoles(principal.user, targets);
    return true;
  }

  private checkRoles(user: AuthUser, targets: Targets): void {
    const roles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES, targets);
    if (roles && !roles.includes(user.role)) {
      throw new DomainError('forbidden_role', 'Vaša uloga nema pravo na ovu radnju.', 403, { role: user.role });
    }
  }
}
