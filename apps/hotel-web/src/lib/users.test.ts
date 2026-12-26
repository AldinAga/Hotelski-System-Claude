import { describe, expect, it } from 'vitest';
import { assignableRoles, canEdit, canResetTotp, totpSecretOf, type HotelUser } from './users';

const user = (id: string, role: HotelUser['role']): HotelUser => ({
  id,
  email: `${id}@example.com`,
  name: id,
  role,
  active: true,
  totpConfigured: true,
  createdAt: '2026-12-01T08:00:00.000Z',
});

describe('users helpers (the API rules the screen mirrors)', () => {
  // Mutation: return every role for a manager -> 'owner' appears in the manager's list.
  it('a manager is never offered the owner role; an owner is offered all four', () => {
    expect(assignableRoles('manager')).toEqual(['manager', 'receptionist', 'housekeeping']);
    expect(assignableRoles('owner')).toEqual(['owner', 'manager', 'receptionist', 'housekeeping']);
  });

  // Mutation: drop the self check or the owner check in canEdit -> one of the false lines turns true.
  it('nobody edits their own row; a manager does not edit an owner; an owner edits another owner', () => {
    const owner = { id: 'o1', role: 'owner' as const };
    const manager = { id: 'm1', role: 'manager' as const };
    expect(canEdit(owner, user('o1', 'owner'))).toBe(false);
    expect(canEdit(owner, user('o2', 'owner'))).toBe(true);
    expect(canEdit(manager, user('o1', 'owner'))).toBe(false);
    expect(canEdit(manager, user('m1', 'manager'))).toBe(false);
    expect(canEdit(manager, user('r1', 'receptionist'))).toBe(true);
  });

  // Mutation: allow a manager, or roles without TOTP -> a false line turns true.
  it('TOTP reset: the owner only, for another owner or a manager', () => {
    const owner = { id: 'o1', role: 'owner' as const };
    expect(canResetTotp(owner, user('m1', 'manager'))).toBe(true);
    expect(canResetTotp(owner, user('o2', 'owner'))).toBe(true);
    expect(canResetTotp(owner, user('o1', 'owner'))).toBe(false);
    expect(canResetTotp(owner, user('r1', 'receptionist'))).toBe(false);
    expect(canResetTotp({ id: 'm1', role: 'manager' }, user('m2', 'manager'))).toBe(false);
  });

  it('reads the secret out of an otpauth URI, and nothing out of garbage', () => {
    expect(totpSecretOf('otpauth://totp/Hotel:ana%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Hotel')).toBe('JBSWY3DPEHPK3PXP');
    expect(totpSecretOf('nije adresa')).toBeNull();
  });
});
