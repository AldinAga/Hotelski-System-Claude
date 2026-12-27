import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { EturistaController } from './eturista.controller';
import { EturistaService } from './eturista.service';

// StaysModule (check-in and check-out hooks), GuestsModule (a guest added in house) and BusinessDayModule (the
// unsent count) import this module; it must never import any of them (a Nest cycle). LicensingModule gives the
// licence checks and the SecretBox that opens the document number for the export.
@Module({
  imports: [LicensingModule],
  controllers: [EturistaController],
  providers: [EturistaService],
  exports: [EturistaService],
})
export class EturistaModule {}
