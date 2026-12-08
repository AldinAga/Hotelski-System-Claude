import type { DocumentContent } from '../folio/documents.service';
import { NoopSefProvider } from './noop-sef.provider';

describe('NoopSefProvider', () => {
  it('always fails with the same reason and is not retryable', async () => {
    const doc = { id: 'd', number: 'F-2026-000001', issuedAt: '2026-11-02T08:00:00.000Z', content: {} as DocumentContent };
    const provider = new NoopSefProvider();
    const expected = { ok: false, reason: 'SEF nije konfigurisan.', retryable: false };
    expect(await provider.submit(doc)).toEqual(expected);
    expect(await provider.submit(doc)).toEqual(expected);
  });
});
