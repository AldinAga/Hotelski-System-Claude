import { Logger } from '@nestjs/common';
import type { SyncHandlers } from '../sync/handlers';
import type { PaymentProvider } from './payment.provider';
import { PaymentsModule } from './payments.module';
import type { PaymentsService } from './payments.service';

// H-M1: a hub that takes mock payments says so at error level on every start.

describe('PaymentsModule at start', () => {
  afterEach(() => jest.restoreAllMocks());

  const started = (provider: PaymentProvider | null): jest.SpyInstance => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const mod = new PaymentsModule({} as SyncHandlers, {} as PaymentsService, provider);
    mod.onApplicationBootstrap();
    mod.onModuleDestroy();
    return error;
  };

  it('logs an error while the mock provider is active', () => {
    expect(started({ name: 'mock' } as PaymentProvider).mock.calls).toEqual([[expect.stringContaining('HUB_PAYMENT_PROVIDER=mock')]]);
  });

  it('is quiet without a provider or with a real one', () => {
    expect(started(null)).not.toHaveBeenCalled();
    expect(started({ name: 'bank' } as PaymentProvider)).not.toHaveBeenCalled();
  });
});
