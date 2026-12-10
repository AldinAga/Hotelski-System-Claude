import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type { PairResponse } from '@hotel/hub-protocol';
import { TenantsService } from './tenants.service';

// The installation calls this once, from its hub settings page (Task 3). No
// credential yet: the one-time code and the signed licence are the proof.
@Controller('v1/pair')
export class PairingController {
  constructor(private readonly tenants: TenantsService) {}

  @Post()
  @HttpCode(201)
  pair(@Body() body: unknown): Promise<PairResponse> {
    return this.tenants.pair(body);
  }
}
