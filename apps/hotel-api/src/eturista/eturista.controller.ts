import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import type { EturistaRow, ExportBundle } from './eturista-provider';
import { EturistaService } from './eturista.service';

// e-Turista, hotel.eturista, for the front desk (owner, manager, receptionist; housekeeping sees no guests).
// In safe mode eturista.view (list), eturista.export and eturista.check_out keep working (spec 9: the guests in the
// house leave and their check-out is reported); eturista.check_in does not. Under a suspension or revocation only
// eturista.view (guests in the house, EturistaService.queue) and eturista.check_out (SUSPENDED_STILL_ALLOWED). Closed to automation keys (@RejectApiKey): the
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

  // Its own action: under a suspension the list stays readable for the guests in the house (eturista.view), the export
  // with identity data and the document number does not. Never cached: it carries the guests' data.
  @Get('export')
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  @LicensedAction('hotel.eturista', 'eturista.export')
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
