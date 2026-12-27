import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import type { EturistaRow, ExportBundle } from './eturista-provider';
import { EturistaService } from './eturista.service';

// e-Turista, hotel.eturista, for the front desk (owner, manager, receptionist; housekeeping sees no guests).
// In safe mode eturista.view (list and export) and eturista.check_out keep working (spec 9: the guests in the house
// leave and their check-out is reported); eturista.check_in does not. Closed to automation keys (@RejectApiKey): the
// export carries identity data and the document number, which a key never reads (docs/contracts/eturista.md).

@Controller('eturista')
@Roles('owner', 'manager', 'receptionist')
@RejectApiKey()
export class EturistaController {
  constructor(private readonly eturista: EturistaService) {}

  @Get('queue')
  @LicensedAction('hotel.eturista', 'eturista.view')
  queue(@Query() query: Record<string, unknown>): Promise<EturistaRow[]> {
    return this.eturista.queue(query);
  }

  @Get('export')
  @LicensedAction('hotel.eturista', 'eturista.view')
  export(@CurrentUser() actor: AuthUser, @Query() query: Record<string, unknown>): Promise<ExportBundle> {
    return this.eturista.export(query, actor);
  }

  @Post('check-in/:stayGuestId')
  @HttpCode(200)
  @LicensedAction('hotel.eturista', 'eturista.check_in')
  checkIn(@CurrentUser() actor: AuthUser, @Param('stayGuestId') id: string, @Body() body: unknown): Promise<EturistaRow> {
    return this.eturista.mark('check_in', id, body, actor);
  }

  @Post('check-out/:stayGuestId')
  @HttpCode(200)
  @LicensedAction('hotel.eturista', 'eturista.check_out')
  checkOut(@CurrentUser() actor: AuthUser, @Param('stayGuestId') id: string, @Body() body: unknown): Promise<EturistaRow> {
    return this.eturista.mark('check_out', id, body, actor);
  }
}
