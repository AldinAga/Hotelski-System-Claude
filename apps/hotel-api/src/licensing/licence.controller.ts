import { Controller, Get, Inject } from '@nestjs/common';
import { count, eq } from 'drizzle-orm';
import { RejectApiKey, Roles } from '../auth/auth.guard';
import { appUser, unit } from '../db/schema';
import { DB, type Db } from '../db/tokens';
import { buildLicenceDetails, type LicenceDetails } from './licence-details';
import { LicenceService, type LicenceSnapshot } from './licence.service';
import { LicenceStore } from './licence.store';
import { Unlicensed } from './licensed-action';

// Works without a licence (the status is what an unlicensed installation needs
// to see). Not @Public: it needs a signed-in user. Not for an automation key: the licence and installation are
// the owner's business with the Central Admin.
@Controller('licence')
@RejectApiKey()
export class LicenceController {
  constructor(
    private readonly licence: LicenceService,
    private readonly store: LicenceStore,
    @Inject(DB) private readonly db: Db,
  ) {}

  @Get()
  @Unlicensed()
  status(): LicenceSnapshot {
    return this.licence.snapshot();
  }

  // The licence screen: installation id, validity, modules, limits with usage,
  // last contact and the announced update. Owner and manager only, and it must
  // answer in every licence state (that is when it is needed most).
  @Get('details')
  @Roles('owner', 'manager')
  @Unlicensed()
  async details(): Promise<LicenceDetails> {
    const [record, update, rooms, users] = await Promise.all([
      this.store.get(),
      this.store.getUpdateState(),
      this.db.select({ n: count() }).from(unit).where(eq(unit.active, true)),
      this.db.select({ n: count() }).from(appUser).where(eq(appUser.active, true)),
    ]);
    return buildLicenceDetails({
      snapshot: this.licence.snapshot(),
      installationId: record?.installationId ?? null,
      lastContactAt: record?.lastContactAt ?? null,
      target: update.target,
      telemetryRefusal: this.licence.telemetryRefusal(),
      // The same counts assertLimit is checked against (units.service, users.service).
      used: { rooms: rooms[0].n, users: users[0].n },
    });
  }
}
