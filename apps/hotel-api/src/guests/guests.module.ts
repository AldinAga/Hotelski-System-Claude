import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { GuestsController, StayGuestsController } from './guests.controller';
import { GuestsService } from './guests.service';

// GuestsService.ensurePrimary is used by check-in (StaysModule, Task 5). LicensingModule gives the SecretBox that
// seals the document number.
@Module({
  imports: [LicensingModule],
  controllers: [GuestsController, StayGuestsController],
  providers: [GuestsService],
  exports: [GuestsService],
})
export class GuestsModule {}
