import { Body, Controller, Param, Post } from '@nestjs/common';
import { AllowApiKey, CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import type { BookResult } from '../reservations/reservations.service';
import { IcalConvertService } from './ical-convert.service';
import { ICAL_MODULE } from './ical-feeds.service';

// The front desk turns a channel block into a reservation (R10). A new reservation: not in safe mode.
@Controller('ical/events')
export class IcalConvertController {
  constructor(private readonly convert: IcalConvertService) {}

  /** `{ holder, adults, children?, ratePlanId, note? }`; 201 `{ reservationId, number }`, the same again for a converted event. */
  @Post(':feedId/:key/convert')
  @AllowApiKey()
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction(ICAL_MODULE, 'ical.convert')
  run(
    @CurrentUser() user: AuthUser,
    @Param('feedId') feedId: string,
    @Param('key') key: string,
    @Body() body: unknown,
  ): Promise<BookResult> {
    return this.convert.convert(user, feedId, key, body);
  }
}
