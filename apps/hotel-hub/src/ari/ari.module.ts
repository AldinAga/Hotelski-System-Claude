import { Module, type OnModuleInit } from '@nestjs/common';
import { SyncHandlers } from '../sync/handlers';
import { SyncModule } from '../sync/sync.module';
import { AriStore } from './ari.store';

// ARI from installations (plan Task 4): ari.delta writes ari_day; the public
// API (Task 5) reads it through AriStore.search.
@Module({
  imports: [SyncModule],
  providers: [AriStore],
  exports: [AriStore],
})
export class AriModule implements OnModuleInit {
  constructor(
    private readonly handlers: SyncHandlers,
    private readonly store: AriStore,
  ) {}

  onModuleInit(): void {
    this.handlers.register('ari.delta', (tx, tenantId, msg) => this.store.apply(tx, tenantId, msg));
  }
}
