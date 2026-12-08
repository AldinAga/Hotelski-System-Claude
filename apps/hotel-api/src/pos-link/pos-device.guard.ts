import { createParamDecorator, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { DomainError } from '../common/domain-error';
import { PosLinkService, type PosDevice } from './pos-link.service';

type PosRequest = Request & { posDevice?: PosDevice };

/** The device the request was authenticated as; only on routes behind PosDeviceGuard. */
export const CurrentDevice = createParamDecorator((_: unknown, ctx: ExecutionContext): PosDevice => {
  const device = ctx.switchToHttp().getRequest<PosRequest>().posDevice;
  if (!device) throw new Error('CurrentDevice used on a route without PosDeviceGuard');
  return device;
});

/**
 * The POS routes have no session (@Public): the till sends its id and
 * credential in X-Device-Id and X-Device-Credential. Every failure (missing
 * header, unknown device, wrong credential, revoked device) is the same 401.
 * Nest runs this after the global guards, so the module licence answers first.
 */
@Injectable()
export class PosDeviceGuard implements CanActivate {
  constructor(private readonly pos: PosLinkService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PosRequest>();
    const device = await this.pos.authenticate(req.headers['x-device-id'], req.headers['x-device-credential']);
    if (!device) throw new DomainError('device_unauthorized', 'POS uređaj nije prijavljen.', 401);
    req.posDevice = device;
    return true;
  }
}
