import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { refuseKeyFields } from '../auth/api-key-fields';
import { AllowApiKey, CurrentUser, Roles, type AuthRequest } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { asBody } from '../common/input';
import type { StayGuestView } from '../guests/guests.service';
import { InHouseGate, inHouseOnly } from '../licensing/in-house-gate';
import type { LicenceRequest } from '../licensing/licence.guard';
import { InHouseRead, LicensedAction } from '../licensing/licensed-action';
import {
  ReservationsService,
  type BookInput,
  type BookResult,
  type QuoteView,
  type ReservationSummary,
  type ReservationView,
  type StayView,
} from './reservations.service';

// The front desk (receptionist, manager, owner) books, reads and changes
// reservations; housekeeping does not see guests' bookings.

type InHouseGuest = Pick<StayGuestView, 'id' | 'firstName' | 'lastName' | 'language' | 'isPrimary'>;
/** GET /reservations/:id under a lock (InHouseGate): what the check-out needs, nothing else of the people on it. */
export type InHouseReservationView = Omit<ReservationView, 'note' | 'holder' | 'stays' | 'propertyName'> & {
  holder: Pick<ReservationView['holder'], 'id' | 'firstName' | 'lastName' | 'language'>;
  stays: Array<Omit<StayView, 'guests'> & { guests: InHouseGuest[] }>;
};

/**
 * "Gosti u kući" (owner decision 2026-12-27): only the stays in the house (the others, their guests and dates stay
 * out, and so does their amount); of the holder and the guests only the names and the language (no e-mail, phone,
 * note, nor the e-Turista identity fields: sex, birth date, citizenship, document, address); no reservation note, and
 * no property name (only the printed confirmation uses it, and the in-house view offers none).
 */
export function inHouseViewOf(view: ReservationView): InHouseReservationView {
  const { note: _note, propertyName: _propertyName, holder, stays, ...rest } = view;
  const inHouse = stays.filter((s) => s.status === 'in_house');
  return {
    ...rest,
    holder: { id: holder.id, firstName: holder.firstName, lastName: holder.lastName, language: holder.language },
    stays: inHouse.map((s) => ({
      ...s,
      guests: s.guests.map((g) => ({ id: g.id, firstName: g.firstName, lastName: g.lastName, language: g.language, isPrimary: g.isPrimary })),
    })),
    totalMinor: inHouse.reduce((sum, s) => sum + s.totalMinor, 0),
  };
}

/** Fields of POST /reservations an automation key may not send (403 api_key_field_closed): they touch billing. */
export const KEY_CLOSED_BOOK_FIELDS = ['companyId', 'guarantee'] as const;

@Controller('reservations')
@Roles('owner', 'manager', 'receptionist')
export class ReservationsController {
  constructor(
    private readonly reservations: ReservationsService,
    private readonly inHouse: InHouseGate,
  ) {}

  // A write automation key may book and cancel (wave 1, docs/contracts/mcp-keys.md) and assign a unit (below); quote,
  // the company and the other stay routes stay closed to keys, and so are the company and the guarantee of a new booking.
  @Post()
  @AllowApiKey()
  @LicensedAction('hotel.core', 'reservation.create')
  book(@CurrentUser() actor: AuthUser, @Body() body: unknown, @Req() req: AuthRequest): Promise<BookResult> {
    refuseKeyFields(req, body, KEY_CLOSED_BOOK_FIELDS);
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

  // Under a suspension or revocation: only a reservation with a guest in the house (InHouseGate), for the check-out screen.
  @Get(':id')
  @InHouseRead()
  @LicensedAction('hotel.core', 'reservation.view')
  async get(@Param('id') id: string, @Req() req: LicenceRequest): Promise<ReservationView | InHouseReservationView> {
    await this.inHouse.reservation(req, id);
    const view = await this.reservations.get(id);
    return inHouseOnly(req) ? inHouseViewOf(view) : view;
  }

  @Post(':id/company')
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.update')
  setCompany(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const b = asBody(body);
    return this.reservations.setCompany(id, b.companyId, b.version, actor);
  }

  // Closed to keys like the company: the note is free text the front desk writes.
  @Post(':id/note')
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.update')
  setNote(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<ReservationView> {
    const b = asBody(body);
    return this.reservations.setNote(id, b.note, b.version, actor);
  }

  // A key may not cancel a reservation with money on it ("MCP ne sme da dira novac"): the service answers 409.
  @Post(':id/cancel')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.cancel')
  cancel(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest) {
    return this.reservations.cancel(id, asBody(body).version, actor, { byApiKey: req.apiKey !== undefined });
  }
}

@Controller('stays')
@Roles('owner', 'manager', 'receptionist')
export class StaysController {
  constructor(private readonly reservations: ReservationsService) {}

  // Open to a write key (docs/contracts/mcp-keys.md, "Dodela sobe"): only an expected stay, a unit of the booked type;
  // writes stay.unit_id and the version, never the folio, a payment or a night's price.
  @Post(':id/assign-unit')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction('hotel.core', 'reservation.update')
  assignUnit(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const b = asBody(body);
    return this.reservations.assignUnit(id, b.unitId, b.version, actor);
  }
}
