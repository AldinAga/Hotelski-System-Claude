import { Module } from '@nestjs/common';
import { EturistaModule } from '../eturista/eturista.module';
import { LicensingModule } from '../licensing/licensing.module';
import { GuestsController, StayGuestsController } from './guests.controller';
import { GuestsService } from './guests.service';

// GuestsService.ensurePrimary is used by check-in (StaysModule, Task 5). LicensingModule gives the SecretBox that
// seals the document number; EturistaModule the status of a guest added to a stay in the house.
@Module({
  imports: [EturistaModule, LicensingModule],
  controllers: [GuestsController, StayGuestsController],
  providers: [GuestsService],
  exports: [GuestsService],
})
export class GuestsModule {}
