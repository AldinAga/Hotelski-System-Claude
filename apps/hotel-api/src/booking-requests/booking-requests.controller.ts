import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { AllowApiKey, CurrentUser, RejectApiKey, Roles, type AuthRequest } from '../auth/auth.guard';
import { refuseKeyFields } from '../auth/api-key-fields';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { BOOKING_ENGINE, BookingRequestsService, type BookingRequestList, type BookingRequestView } from './booking-requests.service';
import { WidgetSettingsService, type OnlineSettings } from './widget-settings.service';

// Module hotel.booking_engine. The front desk (owner, manager, receptionist)
// sees and decides requests; housekeeping does neither. Reading works in safe
// mode, deciding does not. Each decision body carries `key`: the same key
// again answers with the decision, a decided request is otherwise 409.
@Controller('booking-requests')
@Roles('owner', 'manager', 'receptionist')
export class BookingRequestsController {
  constructor(private readonly requests: BookingRequestsService) {}

  @Get()
  @LicensedAction(BOOKING_ENGINE, 'request.view')
  list(@Query('status') status: unknown): Promise<BookingRequestList> {
    return this.requests.list(status);
  }

  /** `{ new: n }` for the menu: one count, without the availability the list reads per request. */
  @Get('count')
  @LicensedAction(BOOKING_ENGINE, 'request.view')
  count(): Promise<{ new: number }> {
    return this.requests.countNew();
  }

  /** `{ key, guarantee, ratePlanId, unitId? }`: books through ReservationsService.book; 409 no_availability leaves it new. */
  @Post(':id/confirm')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction(BOOKING_ENGINE, 'request.decide')
  confirm(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest): Promise<BookingRequestView> {
    // A key confirms only with pay_at_hotel; card_link and bank_transfer lead to payment and stay with a session (same refusal as POST /reservations).
    if (typeof body === 'object' && body !== null && (body as { guarantee?: unknown }).guarantee !== 'pay_at_hotel') refuseKeyFields(req, body, ['guarantee']);
    return this.requests.confirm(id, body, user);
  }

  /** `{ key, message, arrival?, departure?, unitTypeId? }`: an e-mail to the guest. */
  @Post(':id/offer-alternative')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction(BOOKING_ENGINE, 'request.decide')
  offer(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<BookingRequestView> {
    return this.requests.offerAlternative(id, body, user);
  }

  /** `{ key, reason }`: an e-mail to the guest. */
  @Post(':id/decline')
  @AllowApiKey()
  @HttpCode(200)
  @LicensedAction(BOOKING_ENGINE, 'request.decide')
  decline(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<BookingRequestView> {
    return this.requests.decline(id, body, user);
  }
}

@Controller('settings/online')
@Roles('owner', 'manager')
export class OnlineSettingsController {
  constructor(private readonly widget: WidgetSettingsService) {}

  @Get()
  @LicensedAction(BOOKING_ENGINE, 'widget.view')
  get(): Promise<OnlineSettings> {
    return this.widget.get();
  }

  // The allowed origins and the widget key decide who may call the public API: people only, never an automation key.
  @Put()
  @RejectApiKey()
  @LicensedAction(BOOKING_ENGINE, 'widget.manage')
  update(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<OnlineSettings> {
    return this.widget.update(body, user);
  }

  @Post('rotate-key')
  @RejectApiKey()
  @LicensedAction(BOOKING_ENGINE, 'widget.manage')
  rotate(@CurrentUser() user: AuthUser): Promise<OnlineSettings> {
    return this.widget.rotateKey(user);
  }
}
