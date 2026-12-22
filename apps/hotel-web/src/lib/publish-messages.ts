import { ApiError } from './api';
import { messageFor } from './messages';

/** GET /site/versions (hotel-api website/site-publish.service.ts). */
export interface SiteVersions {
  live: number | null;
  versions: Array<{ version: number; publishedAt: string; publishedBy: string }>;
}

/** Refusals of publishing and rollback, in the reception's words (messages.ts covers the rest). */
const PUBLISH_MESSAGES: Record<string, string> = {
  hub_not_paired: 'Instalacija još nije uparena sa hubom, pa sajt nema gde da se objavi. Uparite je u podešavanjima (Veza sa hubom).',
  hub_unavailable: 'Hub nije odgovorio, pa sajt nije objavljen. Pokušajte ponovo: fotografije koje su već stigle ne šalju se opet.',
  hub_not_licensed: 'Licenca nije aktivna na hubu, pa sajt nije objavljen. Obratite se podršci.',
  site_media_missing: 'Neka fotografija sajta nije pronađena na disku. Otpremite je ponovo u galeriju, pa objavite.',
  version_not_found: 'Ta verzija sajta ne postoji. Osvežite prikaz.',
};

export function publishMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return messageFor(err);
  if (PUBLISH_MESSAGES[err.code]) return PUBLISH_MESSAGES[err.code];
  const field = typeof err.details?.field === 'string' ? err.details.field : '';
  if (err.code === 'validation_failed' && /^package\.property\.(address|city)$/.test(field)) {
    return 'Upišite adresu i grad objekta u pravnom profilu, pa objavite ponovo. Sajt ih prikazuje gostima i pretraživačima.';
  }
  if (err.code === 'validation_failed' && field.startsWith('package.')) {
    return `Sadržaj sajta još nije spreman za objavu (polje „${field.slice('package.'.length)}“). Proverite ga u uređivaču.`;
  }
  return messageFor(err);
}
