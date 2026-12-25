import { DomainError } from '../common/domain-error';
import type { AuthRequest } from './auth.guard';

/**
 * On a route open to a write key (@AllowApiKey), fields the key may still not send (docs/contracts/mcp-keys.md,
 * "Polja zatvorena ključu"): the field's presence is enough, null too. Called by the handler before anything changes;
 * a session (no req.apiKey) passes untouched.
 */
export function refuseKeyFields(req: AuthRequest, body: unknown, fields: readonly string[]): void {
  if (!req.apiKey || typeof body !== 'object' || body === null) return;
  const field = fields.find((f) => Object.prototype.hasOwnProperty.call(body, f));
  if (field) throw new DomainError('api_key_field_closed', 'Ovo polje nije dozvoljeno ključu za automatizaciju.', 403, { field });
}
