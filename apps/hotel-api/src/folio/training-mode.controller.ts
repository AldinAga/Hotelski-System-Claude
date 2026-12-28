import { Body, Controller, Get, Put } from '@nestjs/common';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { TrainingModeService, type TrainingModeView } from './training-mode.service';

// Training mode (docs/contracts/proforma-and-test-mode.md). The front desk reads it (the folio shows the banner and
// the receipt choice at a payment); only the owner changes it ('fiscal.training.manage' of the fiscal contract).
// Reading works in safe mode (settings.view); changing does not (settings.manage). Never an automation key.
@Controller('settings/training-mode')
export class TrainingModeController {
  constructor(private readonly training: TrainingModeService) {}

  @Get()
  @Roles('owner', 'manager', 'receptionist')
  @LicensedAction('hotel.folio', 'settings.view')
  get(): Promise<TrainingModeView> {
    return this.training.get();
  }

  @Put()
  @Roles('owner')
  @RejectApiKey()
  @LicensedAction('hotel.folio', 'settings.manage')
  update(@CurrentUser() actor: AuthUser, @Body() body: unknown): Promise<TrainingModeView> {
    return this.training.update(body, actor);
  }
}
