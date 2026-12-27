import { Body, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { refuseKeyFields } from '../auth/api-key-fields';
import { AllowApiKey, CurrentUser, Roles, type AuthRequest } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { UnitsService, type UnitTypeView, type UnitView } from './units.service';

// Reading is open to every signed-in role; changes are owner and manager only. A write automation key may make and
// change types and units (wave 1, docs/contracts/mcp-keys.md).

/** A key may not decide who reports a unit's guests to e-Turista: 'owner' takes them out of the hotel's reporting. */
const UNIT_KEY_CLOSED = ['registrationParty'] as const;

@Controller('unit-types')
export class UnitTypesController {
  constructor(private readonly units: UnitsService) {}

  @Get()
  @LicensedAction('hotel.core', 'unit.view')
  list(): Promise<UnitTypeView[]> {
    return this.units.listTypes();
  }

  @Post()
  @AllowApiKey()
  @LicensedAction('hotel.core', 'unit.manage')
  @Roles('owner', 'manager')
  create(@CurrentUser() actor: AuthUser, @Body() body: unknown): Promise<UnitTypeView> {
    return this.units.createType(actor, body);
  }

  @Patch(':id')
  @AllowApiKey()
  @LicensedAction('hotel.core', 'unit.manage')
  @Roles('owner', 'manager')
  update(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<UnitTypeView> {
    return this.units.updateType(actor, id, body);
  }
}

@Controller('units')
export class UnitsController {
  constructor(private readonly units: UnitsService) {}

  @Get()
  @LicensedAction('hotel.core', 'unit.view')
  list(): Promise<UnitView[]> {
    return this.units.listUnits();
  }

  @Post()
  @AllowApiKey()
  @LicensedAction('hotel.core', 'unit.manage')
  @Roles('owner', 'manager')
  create(@CurrentUser() actor: AuthUser, @Body() body: unknown, @Req() req: AuthRequest): Promise<UnitView> {
    refuseKeyFields(req, body, UNIT_KEY_CLOSED);
    return this.units.createUnit(actor, body);
  }

  @Patch(':id')
  @AllowApiKey()
  @LicensedAction('hotel.core', 'unit.manage')
  @Roles('owner', 'manager')
  update(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown, @Req() req: AuthRequest): Promise<UnitView> {
    refuseKeyFields(req, body, UNIT_KEY_CLOSED);
    return this.units.updateUnit(actor, id, body);
  }
}
