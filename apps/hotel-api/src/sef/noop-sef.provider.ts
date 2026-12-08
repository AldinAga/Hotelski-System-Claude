import { Injectable } from '@nestjs/common';
import type { SefDocument, SefProvider, SefResult } from './sef.provider';

/** The default provider: no SEF connection is configured, so every submission fails the same way. */
@Injectable()
export class NoopSefProvider implements SefProvider {
  async submit(_doc: SefDocument): Promise<SefResult> {
    return { ok: false, reason: 'SEF nije konfigurisan.', retryable: false };
  }
}
