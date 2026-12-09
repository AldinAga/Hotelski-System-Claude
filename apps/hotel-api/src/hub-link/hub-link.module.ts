import { Module } from '@nestjs/common';
import { HubLinkService } from './hub-link.service';

@Module({
  providers: [HubLinkService],
  exports: [HubLinkService],
})
export class HubLinkModule {}
