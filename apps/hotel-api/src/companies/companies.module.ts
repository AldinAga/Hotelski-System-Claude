import { Module } from '@nestjs/common';
import { FolioModule } from '../folio/folio.module';
import { CompaniesController } from './companies.controller';
import { CompaniesService } from './companies.service';
import { CompanyInvoiceController } from './company-invoice.controller';
import { CompanyInvoiceService } from './company-invoice.service';

// Companies (hotel.b2b). ReservationsService uses lockAssignableCompany, a
// plain function, so this module is imported by nobody. The company invoice
// is a folio document (FolioModule exports DocumentsService).
@Module({
  imports: [FolioModule],
  controllers: [CompaniesController, CompanyInvoiceController],
  providers: [CompaniesService, CompanyInvoiceService],
})
export class CompaniesModule {}
