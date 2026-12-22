import { Module } from '@nestjs/common';
import { LegalModule } from '../legal/legal.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

// Read only: no table, no migration, no manifest module. The numbers come from tables that exist.
@Module({
  imports: [LegalModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
