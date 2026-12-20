import { Module, type OnModuleInit } from '@nestjs/common';
import { AriModule } from '../ari/ari.module';
import { SyncHandlers } from '../sync/handlers';
import { SyncModule } from '../sync/sync.module';
import { TenantsModule } from '../tenants/tenants.module';
import { PublicCorsGuard } from './cors.guard';
import { HubMail } from './hub-mail';
import { PublicApiController } from './public-api.controller';
import { PublicRequestPurge } from './public-request-purge';
import { PublicRequestsService } from './public-requests.service';
import { RateLimiter } from './rate-limit';
import { HubTurnstile } from './turnstile';

// The public booking API (plan Task 5): search and booking requests by public
// key, and the two channel messages it owns: settings.public (public key,
// domain, unit types) and request.outcome (status of a guest's request).
@Module({
  imports: [TenantsModule, SyncModule, AriModule],
  controllers: [PublicApiController],
  providers: [PublicRequestsService, PublicCorsGuard, RateLimiter, HubTurnstile, HubMail, PublicRequestPurge],
})
export class PublicApiModule implements OnModuleInit {
  constructor(
    private readonly handlers: SyncHandlers,
    private readonly requests: PublicRequestsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('settings.public', (tx, tenantId, msg) => this.requests.applySettings(tx, tenantId, msg));
    this.handlers.register('request.outcome', (tx, tenantId, msg) => this.requests.applyOutcome(tx, tenantId, msg));
  }
}
