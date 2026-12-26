import type { UserRole } from './use-role';

/** A row of GET /users (UserListItem in hotel-api): no password, TOTP secret or session ever. */
export interface HotelUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  totpConfigured: boolean;
  createdAt: string;
}

/** POST /users and PATCH /users/:id: totpUri only when the change gave an owner or manager a new TOTP secret. */
export interface SavedUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  totpUri?: string;
}

export const ROLE_LABEL: Record<UserRole, string> = {
  owner: 'Vlasnik',
  manager: 'Menadžer',
  receptionist: 'Recepcioner',
  housekeeping: 'Domaćinstvo',
};

const ALL_ROLES: UserRole[] = ['owner', 'manager', 'receptionist', 'housekeeping'];

/** Roles that sign in with a TOTP code (requiresTotp in hotel-api); reset-totp is only for these. */
export const TOTP_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['owner', 'manager']);

/** Same as the API: only an owner gives or changes the owner role (role_not_allowed otherwise). */
export function assignableRoles(actor: UserRole): UserRole[] {
  return actor === 'owner' ? ALL_ROLES : ALL_ROLES.filter((r) => r !== 'owner');
}

/** Whether the actor may change this row: never their own (cannot_modify_self), and an owner only as an owner. */
export function canEdit(actor: { id: string; role: UserRole }, target: HotelUser): boolean {
  if (actor.id === target.id) return false;
  return actor.role === 'owner' || target.role !== 'owner';
}

/** "Resetuj TOTP": the owner only (@Roles('owner')), for another owner or a manager. */
export function canResetTotp(actor: { id: string; role: UserRole }, target: HotelUser): boolean {
  return actor.role === 'owner' && actor.id !== target.id && TOTP_ROLES.has(target.role);
}

/** The Base32 secret of an otpauth:// URI, for typing it in by hand; null when there is none. */
export function totpSecretOf(uri: string): string | null {
  try {
    return new URL(uri).searchParams.get('secret');
  } catch {
    return null;
  }
}
