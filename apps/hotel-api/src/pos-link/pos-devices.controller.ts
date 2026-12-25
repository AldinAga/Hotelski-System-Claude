import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { asBody, requireText } from '../common/input';
import { LicensedAction } from '../licensing/licensed-action';
import { POS_LINK_MODULE, PosLinkService, type PosDeviceView } from './pos-link.service';

// Module hotel.pos_link, action pos.device.manage: owner and manager only. The
// credential is in the response of create and nowhere else, so that answer is
// never cached. A device credential is a lasting access that would outlive a
// revoked automation key: create and revoke are for people only (@RejectApiKey).
@Controller('pos/devices')
@LicensedAction(POS_LINK_MODULE, 'pos.device.manage')
@Roles('owner', 'manager')
export class PosDevicesController {
  constructor(private readonly pos: PosLinkService) {}

  @Post()
  @RejectApiKey()
  @Header('Cache-Control', 'no-store')
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const name = requireText(asBody(body), 'name', 100);
    const { id, credential } = await this.pos.createDevice(name, user);
    return { id, credential };
  }

  @Get()
  @LicensedAction(POS_LINK_MODULE, 'pos.device.view')
  list(): Promise<PosDeviceView[]> {
    return this.pos.listDevices();
  }

  @Post(':id/revoke')
  @RejectApiKey()
  @HttpCode(200)
  revoke(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.pos.revokeDevice(id, user);
  }
}
