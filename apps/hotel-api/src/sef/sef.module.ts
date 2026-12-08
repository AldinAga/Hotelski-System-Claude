import { Module } from '@nestjs/common';
import { NoopSefProvider } from './noop-sef.provider';
import { SefController } from './sef.controller';
import { SEF_PROVIDER } from './sef.provider';
import { SefService } from './sef.service';

// SEF submission of company invoices (hotel.b2b). The provider defaults to Noop;
// a real one replaces the useClass here.
@Module({
  controllers: [SefController],
  providers: [SefService, { provide: SEF_PROVIDER, useClass: NoopSefProvider }],
})
export class SefModule {}
