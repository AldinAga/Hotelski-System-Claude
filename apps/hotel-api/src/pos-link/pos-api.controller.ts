import { Body, Controller, Get, Header, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/auth.guard';
import { LicensedAction } from '../licensing/licensed-action';
import { CurrentDevice, PosDeviceGuard } from './pos-device.guard';
import { POS_LINK_MODULE, PosLinkService, type InHouseGuest, type PosDevice } from './pos-link.service';

// What the POS till calls. No session (@Public): PosDeviceGuard checks the
// device headers, and the module licence is checked by the global guard before
// it. The bill id of the POS is the idempotency key (docs/contracts/pos-link.md).
// A write answers 201 with the new line, or 200 with the first one on a repeat.
@Controller('pos')
@Public()
@UseGuards(PosDeviceGuard)
export class PosApiController {
  constructor(private readonly pos: PosLinkService) {}

  @Get('in-house')
  @LicensedAction(POS_LINK_MODULE, 'pos.in_house')
  @Header('Cache-Control', 'no-store')
  inHouse(@Query('q') q: unknown): Promise<InHouseGuest[]> {
    return this.pos.inHouse(q);
  }

  @Post('charges')
  @LicensedAction(POS_LINK_MODULE, 'pos.charge')
  @Header('Cache-Control', 'no-store')
  async charge(@CurrentDevice() device: PosDevice, @Body() body: unknown, @Res() res: Response) {
    const written = await this.pos.charge(device, body);
    res.status(written.created ? 201 : 200).json(written.view);
  }

  @Post('charges/:key/void')
  @LicensedAction(POS_LINK_MODULE, 'pos.charge')
  @Header('Cache-Control', 'no-store')
  async voidCharge(@CurrentDevice() device: PosDevice, @Param('key') key: string, @Res() res: Response) {
    const written = await this.pos.voidCharge(device, key);
    res.status(written.created ? 201 : 200).json(written.view);
  }
}
