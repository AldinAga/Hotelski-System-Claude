import { Module } from '@nestjs/common';
import { FolioModule } from '../folio/folio.module';
import { PosApiController } from './pos-api.controller';
import { PosDeviceGuard } from './pos-device.guard';
import { PosDevicesController } from './pos-devices.controller';
import { PosLinkService } from './pos-link.service';

// The POS link (phase 2, Task 6): devices managed by the owner or manager, and
// the three calls a till makes. It posts through FolioService, so FolioModule
// must not import this module.
@Module({
  imports: [FolioModule],
  controllers: [PosDevicesController, PosApiController],
  providers: [PosLinkService, PosDeviceGuard],
})
export class PosLinkModule {}
