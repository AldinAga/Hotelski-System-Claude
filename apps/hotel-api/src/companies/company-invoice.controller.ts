import { Body, Controller, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { parseKey } from '../common/idempotency';
import { asBody } from '../common/input';
import { LicensedAction } from '../licensing/licensed-action';
import { B2B_MODULE } from './companies.service';
import { CompanyInvoiceService } from './company-invoice.service';

// POST /stays/:id/folio/company-invoice, body { key }: 201 with the new document,
// 200 with the first one when the key is repeated. Not in safe mode. The invoice
// goes to SEF: never an automation key (docs/contracts/mcp-keys.md).
@Controller()
@RejectApiKey()
export class CompanyInvoiceController {
  constructor(private readonly invoices: CompanyInvoiceService) {}

  @Post('stays/:id/folio/company-invoice')
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(B2B_MODULE, 'invoice.issue')
  async issue(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown, @Res() res: Response) {
    const written = await this.invoices.issue(id, actor, parseKey(asBody(body)));
    res.status(written.created ? 201 : 200).json(written.view);
  }
}
