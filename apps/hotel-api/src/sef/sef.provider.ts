import type { DocumentContent } from '../folio/documents.service';

// SEF (the Serbian e-invoice system) is reached through a provider chosen at
// startup; until one is configured the app runs NoopSefProvider (SEF_PROVIDER).

export const SEF_PROVIDER = Symbol('SEF_PROVIDER');

/** A company invoice as the provider receives it: the stored document, unchanged. */
export interface SefDocument {
  id: string;
  number: string;
  issuedAt: string;
  content: DocumentContent;
}

export type SefResult = { ok: true; externalId: string } | { ok: false; reason: string; retryable: boolean };

export interface SefProvider {
  submit(doc: SefDocument): Promise<SefResult>;
}
