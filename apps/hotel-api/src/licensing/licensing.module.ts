import { Module } from '@nestjs/common';
import { ActivationService } from './activation.service';
import { MetricsContributor } from './contributors/metrics.contributor';
import { TelemetryContributor } from './contributors/telemetry.contributor';
import { UpdateContributor } from './contributors/update.contributor';
import { CrashModule } from './crash/crash.module';
import { HEARTBEAT_CONTRIBUTORS } from './heartbeat-payload';
import { LicenceController } from './licence.controller';
import { InHouseGate } from './in-house-gate';
import { LicenceService } from './licence.service';
import { LicenceStore } from './licence.store';
import { LICENSING_CONFIG, loadLicensingConfig, type LicensingConfig } from './licensing.config';

// Reads the licensing environment once at boot. Missing parts leave licensing
// unconfigured (503 on activation); a present but wrong value stops the boot.
// LicenceGuard is global (registered in AppModule after AuthGuard): every
// route of the app passes through it.
// The heartbeat body is assembled from the three contributors below, each
// owning fields of it (heartbeat-payload.ts FIELD_OWNER).
@Module({
  imports: [CrashModule],
  controllers: [LicenceController],
  providers: [
    { provide: LICENSING_CONFIG, useFactory: (): LicensingConfig => loadLicensingConfig(process.env) },
    LicenceStore,
    ActivationService,
    TelemetryContributor,
    MetricsContributor,
    UpdateContributor,
    {
      provide: HEARTBEAT_CONTRIBUTORS,
      useFactory: (telemetry: TelemetryContributor, metrics: MetricsContributor, update: UpdateContributor) => [
        telemetry,
        metrics,
        update,
      ],
      inject: [TelemetryContributor, MetricsContributor, UpdateContributor],
    },
    LicenceService,
    InHouseGate,
  ],
  exports: [LICENSING_CONFIG, LicenceStore, ActivationService, LicenceService, InHouseGate],
})
export class LicensingModule {}
