import type { UpdateTarget } from './heartbeat-payload';
import type { LicenceSnapshot, LicenceState, RenewalStatus } from './licence.service';

/** The limit keys the hotel can count itself; every other limit has used = null. */
export type MeasuredLimit = 'rooms' | 'users';

/** What owner and manager see on the licence screen (GET /licence/details). No keys, no signature. */
export interface LicenceDetails {
  installationId: string | null;
  state: LicenceState;
  reason: string | null;
  validUntil: string | null;
  graceUntil: string | null;
  /** safe_mode or hard_lock: the licence screen says what still works after expiry, as the banner does. */
  expiryMode: string | null;
  /** trial, active, past_due, suspended or cancelled (null before activation); the last two lock reading too. */
  subscriptionStatus: string | null;
  modules: string[];
  limits: Array<{ key: string; limit: number | null; used: number | null }>;
  lastContactAt: string | null;
  /** The target the centre announced; artifacts stay out, the screen has no use for them (H7: report only). */
  update: { version: string; channel: string; notes: string | null } | null;
  /** The centre refuses the full heartbeat body (422): the licence renews, usage data does not arrive. null while it is taken. */
  telemetryRefusal: { code: string; since: string } | null;
  /** The last attempt to get a new licence when it failed (since the API started); left out otherwise. The screen explains why. */
  renewal?: RenewalStatus;
}

export function buildLicenceDetails(input: {
  snapshot: LicenceSnapshot;
  installationId: string | null;
  lastContactAt: Date | null;
  target: UpdateTarget | null;
  used: Record<MeasuredLimit, number>;
  telemetryRefusal: { code: string; since: string } | null;
}): LicenceDetails {
  const { snapshot, target } = input;
  return {
    installationId: input.installationId,
    state: snapshot.state,
    reason: snapshot.reason ?? null,
    validUntil: snapshot.validUntil ?? null,
    graceUntil: snapshot.graceUntil ?? null,
    expiryMode: snapshot.expiryMode ?? null,
    subscriptionStatus: snapshot.subscriptionStatus ?? null,
    modules: [...snapshot.modules],
    limits: Object.entries(snapshot.limits).map(([key, limit]) => ({
      key,
      limit,
      used: key === 'rooms' || key === 'users' ? input.used[key] : null,
    })),
    lastContactAt: input.lastContactAt ? input.lastContactAt.toISOString() : null,
    update: target ? { version: target.version, channel: target.channel, notes: target.notes } : null,
    telemetryRefusal: input.telemetryRefusal,
    ...(snapshot.renewal && !snapshot.renewal.ok ? { renewal: snapshot.renewal } : {}),
  };
}
