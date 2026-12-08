'use client';

import { useModules } from '@/lib/use-modules';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { BusinessDayBadge } from './business-day-badge';

/** "Čišćenje" is in the menu only when the licence includes hotel.housekeeping. */
export function HousekeepingMenu() {
  const modules = useModules();
  return modules.has('hotel.housekeeping') ? <a href="/ciscenje">Čišćenje</a> : null;
}

/** "Održavanje" is in the menu only when the licence includes hotel.maintenance. */
export function MaintenanceMenu() {
  const modules = useModules();
  return modules.has('hotel.maintenance') ? <a href="/odrzavanje">Održavanje</a> : null;
}

/** "POS veza" needs hotel.pos_link and a known owner or manager; hidden until the role is known, like "Firme". */
export function PosMenu() {
  const modules = useModules();
  const role = useRole();
  return modules.has('hotel.pos_link') && role !== null && SETTINGS_ROLES.has(role) ? <a href="/podesavanja/pos">POS veza</a> : null;
}

/** "Firme" needs hotel.b2b and a role that manages companies (owner, manager; @Roles in hotel-api). */
export function CompaniesMenu() {
  const modules = useModules();
  const role = useRole();
  return modules.has('hotel.b2b') && role !== null && SETTINGS_ROLES.has(role) ? <a href="/firme">Firme</a> : null;
}

/**
 * Menu entries of the business day and the business settings. Each is hidden
 * only for a role known to lack the right (housekeeping has no business day;
 * the settings are owner and manager, as @Roles in hotel-api); until the role
 * is known they stay and the API still refuses what it must.
 */
export function BusinessMenu() {
  const role = useRole();
  const showDay = role !== 'housekeeping';
  const showSettings = role === null || SETTINGS_ROLES.has(role);
  return (
    <>
      {showDay && (
        <>
          <a href="/poslovni-dan">Poslovni dan</a>
          <BusinessDayBadge />
        </>
      )}
      {showSettings && (
        <>
          <a href="/podesavanja/poslovanje">Poslovanje</a>
          <a href="/podesavanja/pravni-profil">Pravni profil</a>
        </>
      )}
    </>
  );
}
