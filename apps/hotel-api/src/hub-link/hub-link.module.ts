import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { AriPublisher } from './ari-publisher';
import { HubInboundRegistry } from './hub-inbound.registry';
import { HubLinkController } from './hub-link.controller';
import { HubLinkService } from './hub-link.service';
import { HubOutbox } from './hub-outbox.service';

// The link to hotel-hub (phase 3, Task 3). Modules that talk to the hub import
// this one: HubOutbox to send in their own transaction, HubInboundRegistry to
// handle a message type (register in onModuleInit).
@Module({
  imports: [LicensingModule],
  controllers: [HubLinkController],
  providers: [HubLinkService, HubOutbox, HubInboundRegistry, AriPublisher],
  exports: [HubLinkService, HubOutbox, HubInboundRegistry],
})
export class HubLinkModule {}
