import { Inject, Module, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit, Logger } from '@nestjs/common';
import { errorSummary } from '../domain-error';
import { SyncHandlers } from '../sync/handlers';
import { SyncModule } from '../sync/sync.module';
import { TenantsModule } from '../tenants/tenants.module';
import { paymentProviderFrom } from './mock-payment.provider';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment.provider';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

export const EXPIRY_INTERVAL_MS = 5 * 60_000;

// Card payments (plan Task 14): card_link.create and .cancel from installations, the
// guest's page, the provider's callback and the 5-minute expiry job.
@Module({
  imports: [SyncModule, TenantsModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, { provide: PAYMENT_PROVIDER, useFactory: () => paymentProviderFrom(process.env) }],
})
export class PaymentsModule implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PaymentsModule.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly handlers: SyncHandlers,
    private readonly payments: PaymentsService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider | null,
  ) {}

  onModuleInit(): void {
    this.handlers.register('card_link.create', (tx, tenantId, msg) => this.payments.receiveLink(tx, tenantId, msg));
    // Licence: like every message, only over a channel the gateway holds open for an active tenant; no own check.
    this.handlers.register('card_link.cancel', (tx, tenantId, msg) => this.payments.cancelLink(tx, tenantId, msg));
  }

  onApplicationBootstrap(): void {
    // H-M1: the mock takes any payment signed with a shared secret; an error line on every start keeps it from going unnoticed.
    if (this.provider?.name === 'mock') {
      this.log.error('HUB_PAYMENT_PROVIDER=mock: aktivan je probni provajder plaćanja, nijedna uplata nije stvarna. Samo za staging.');
    }
    this.timer = setInterval(() => {
      this.payments.expireDue().catch((err: unknown) => this.log.error(`expiring payment links failed: ${errorSummary(err)}`));
    }, EXPIRY_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
