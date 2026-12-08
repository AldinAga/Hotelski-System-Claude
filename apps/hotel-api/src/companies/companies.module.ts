import { Module } from '@nestjs/common';
import { CompaniesController } from './companies.controller';
import { CompaniesService } from './companies.service';

// Companies (hotel.b2b). ReservationsService uses lockAssignableCompany, a
// plain function, so this module is imported by nobody.
@Module({
  controllers: [CompaniesController],
  providers: [CompaniesService],
})
export class CompaniesModule {}
