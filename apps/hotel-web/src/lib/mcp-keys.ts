/**
 * Automation keys (MCP) of the owner: the shapes of /mcp-keys and the one source of the scope texts.
 * What each scope may do follows docs/contracts/mcp-keys.md ("Talas 1", "Talas 2", "Dodela sobe", "Polja zatvorena ključu").
 */

export type McpKeyScope = 'read' | 'write';

/** A key as GET /mcp-keys lists it: never the key, never its hash. */
export interface McpKey {
  id: string;
  name: string;
  /** The 8 characters after mk_. */
  keyPrefix: string;
  scope: McpKeyScope;
  userId: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

/** POST /mcp-keys: the only answer that carries the full key. */
export interface CreatedMcpKey extends McpKey {
  key: string;
}

export const MCP_KEY_PREFIX = 'mk_';
export const EXPIRY_DAYS_DEFAULT = 90;
export const EXPIRY_DAYS_MAX = 365;

/** A whole number of days in 1..365, or null. The API would clamp; the form says so instead. */
export function parseExpiryDays(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= EXPIRY_DAYS_MAX ? n : null;
}

export type McpKeyStatus = 'active' | 'expired' | 'revoked';

/** Revoked wins over expired; a key is expired from the moment of expiresAt (the API checks expires_at > now). */
export function mcpKeyStatus(k: Pick<McpKey, 'expiresAt' | 'revokedAt'>, now: Date): McpKeyStatus {
  if (k.revokedAt) return 'revoked';
  return Date.parse(k.expiresAt) <= now.getTime() ? 'expired' : 'active';
}

export const STATUS_LABEL: Record<McpKeyStatus, string> = {
  active: 'Aktivan',
  expired: 'Istekao',
  revoked: 'Opozvan',
};

export const SCOPE_LABEL: Record<McpKeyScope, string> = {
  read: 'Čitanje',
  write: 'Pisanje',
};

export const READ_TEXT = 'Ključ sme samo da čita podatke koje vidi vlasnik, osim šifara, tokena i licence. Ne može ništa da promeni.';

/**
 * Waves 1 and 2 and the room assignment: what a write key may change (the 30 routes of the "Write-open" tables and the fields closed on them). Switching off
 * is PATCH units, unit-types and rate-plans with active: false; a booking or a cancel queues the guest's e-mail.
 */
export const WRITE_OPEN: readonly string[] = [
  'tipove soba i jedinice, uključujući isključivanje sobe i tipa sobe',
  'čistoću sobe',
  'cenovnike i dnevne cene, uključujući isključivanje cenovnika, bez promene pansiona',
  'pravljenje i otkazivanje rezervacije, bez firme i garancije, a rezervaciju sa uplatom ne otkazuje; gost tada dobija e-poruku sa potvrdom ili otkazom',
  'dodelu sobe rezervaciji pre prijave gosta (soba istog tipa, cena ostaje ista), bez premeštanja gosta koji je u kući',
  'osnovne podatke gosta, bez e-adrese',
  'sadržaj sajta (stranice i blokovi), bez objave',
  'zadatke čišćenja i kvarove (pravljenje, dodela čistačici, završetak, status)',
  'blokade jedinica (pravljenje, bez brisanja)',
  'zahteve za rezervaciju (potvrda samo uz plaćanje u objektu, ponuda druge opcije, odbijanje; gost dobija e-poruku)',
  'firme (pravljenje, izmena i deaktivacija), bez faktura, SEF podešavanja i rokova plaćanja',
  'razrešavanje iCal sukoba, pretvaranje iCal blokade u rezervaciju i osvežavanje kanala',
];

/** What a write key may not do, in the owner's words (write-closed, rejected and "Šta ključ nikad ne može"). */
export const WRITE_CLOSED: readonly string[] = [
  'naplate',
  'uplate',
  'povraćaje',
  'zatvaranje dana',
  'korisnike',
  'licencu',
  'podešavanja',
  'fiskalizaciju',
];

/** A create whose answer never came (network, timeout, server error): the key may exist, but it cannot be shown again. */
export const LOST_KEY_TEXT =
  'Odgovor servera nije stigao, pa nije sigurno da li je ključ napravljen. Ako se novi ključ pojavio u listi, opozovite ga i napravite novi: pun ključ ne može ponovo da se prikaže.';

export const WRITE_INTRO = 'Ključ čita isto što i ključ za čitanje i sme da menja samo:';
export const WRITE_CLOSED_TEXT = `Ne sme: ${WRITE_CLOSED.join(', ')}.`;
