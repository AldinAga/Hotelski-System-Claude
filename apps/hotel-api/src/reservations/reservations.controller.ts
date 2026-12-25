import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { AllowApiKey, CurrentUser, Roles, type AuthRequest } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { DomainError } from '../common/domain-error';
import { asBody } from '../common/input';
import { LicensedAction } from '../licensing/licensed-action';
import {
  ReservationsService,
  type BookInput,
  type BookResult,
  type QuoteView,
  type ReservationSummary,
  type ReservationView,
} from './reservations.service';

// The front desk (receptionist, manager, owner) books, reads and changes
// reservations; housekeeping does not see guests' bookings.

/** Fields of POST /reservations an automation key may not send (403 api_key_field_closed): they touch billing. */
export const KEY_CLOSED_BOOK_FIELDS = ['companyId', 'guarantee'] as const;

@Controller('reservations')
@Roles('owner', 'manager', 'receptionist')
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  // A write automation key may book and cancel (wave 1, docs/contracts/mcp-keys.md); quote, the company and the
  // stay routes stay closed to keys, and so are the company and the guarantee of a new booking (wave 2, with payments).
  @Post()
  @AllowApiKey()
  @LicensedAction('hotel.core', 'reservation.create')
  book(@CurrentUser() actor: AuthUser, @Body() body: unknown, @Req() req: AuthRequest): Promise<BookResult> {
    if (req.apiKey) {
      // The field's presence is enough (null too): a key sends neither.
      const field = KEY_CLOSED_BOOK_FIELDS.find((f) => typeof body === 'object' && body !== null && Object.prototype.hasOwnProperty.call(body, f));
      if (field) {
        throw new DomainError('api_key_field_closed', 'Ovo polje nije dozvoljeno ključu za automatizaciju.', 403, { field });
      }
    }
    // book checks the shape itself (parseBookInput), whoever calls it.
    return this.reservations.book(body as BookInput, actor);
  }

  // The price book would charge, for the same body; reads only, so it is a
  // view action and keeps working in safe mode.
  @Post('quote')
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.view')
  quote(@Body() body: unknown): Promise<QuoteView> {
    return this.reservations.quote(body);
  }

  @Get()
  @LicensedAction('hotel.core', 'reservation.view')
  list(
    @Query('from') from: unknown,
    @Query('to') to: unknown,
    @Query('status') status: unknown,
    @Query('q') q: unknown,
  ): Promise<ReservationSummary[]> {
    return this.reservations.list({ from, to, status, q });
  }

  @Get(':id')
  @LicensedAction('hotel.core', 'reservation.view')
  get(@Param('id') id: string): Promise<ReservationView> {
    return this.reservations.get(id);
  }

  @Post(':id/company')
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.update')
  setCompany(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const b = asBody(body);
    return this.reservations.setCompany(id, b.companyId, b.version, actor);
  }

  @Post(':id/cancel')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.cancel')
  cancel(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.reservations.cancel(id, asBody(body).version, actor);
  }
}

@Controller('stays')
@Roles('owner', 'manager', 'receptionist')
export class StaysController {
  constructor(private readonly reservations: ReservationsService) {}

  @Post(':id/assign-unit')
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.update')
  assignUnit(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const b = asBody(body);
    return this.reservations.assignUnit(id, b.unitId, b.version, actor);
  }
}
