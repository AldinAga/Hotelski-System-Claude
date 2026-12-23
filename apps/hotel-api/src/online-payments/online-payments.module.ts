import { Module } from '@nestjs/common';
import { BusinessDayModule } from '../business-day/business-day.module';
import { FolioModule } from '../folio/folio.module';
import { HubLinkModule } from '../hub-link/hub-link.module';
import { MailModule } from '../mail/mail.module';
import { CardLinksController } from './card-links.controller';
import { CardLinksService } from './card-links.service';

// Card payment links through the hub (phase 3, Task 14).
@Module({
  imports: [BusinessDayModule, FolioModule, HubLinkModule, MailModule],
  controllers: [CardLinksController],
  providers: [CardLinksService],
})
export class OnlinePaymentsModule {}
