'use client';

import { ETURISTA_MODULE, ETURISTA_ROLES } from '@/lib/eturista-types';
import { ICAL_MODULE, ICAL_ROLES } from '@/lib/ical-types';
import { reportsVisible } from '@/lib/reports';
import { useModules } from '@/lib/use-modules';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { BusinessDayBadge } from './business-day-badge';
import { RequestsMenu } from './requests-menu';

/**
 * Phase 3 entries. "Zahtevi" (hotel.booking_engine), "Sajt" and "Galerija"
 * (hotel.website) follow the licence only. The settings ("Hub", "Online
 * rezervacije", "Vodič za goste") also need a known owner or manager, like
 * "POS veza".
 */
export function OnlineMenu() {
  const modules = useModules();
  const role = useRole();
  const settings = role !== null && SETTINGS_ROLES.has(role);
  return (
    <>
      <RequestsMenu />
      {modules.has('hotel.website') && (
        <>
          <a href="/sajt">Sajt</a>
          <a href="/sajt/galerija">Galerija</a>
        </>
      )}
      {settings && modules.has('hotel.core') && <a href="/podesavanja/hub">Hub</a>}
      {settings && modules.has('hotel.booking_engine') && <a href="/podesavanja/online">Online rezervacije</a>}
      {settings && modules.has('hotel.guest_portal') && <a href="/podesavanja/vodic">Vodič za goste</a>}
    </>
  );
}

/** "Rezervacije" (arrivals, departures, search) is for the front desk: hidden only for a role known to be housekeeping. */
export function ReservationsMenu() {
  const role = useRole();
  return role === 'housekeeping' ? null : <a href="/rezervacije">Rezervacije</a>;
}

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

/** "iCal kalendari" needs hotel.channels and a known owner, manager or receptionist (the list is for the front desk too). */
export function IcalMenu() {
  const modules = useModules();
  const role = useRole();
  return modules.has(ICAL_MODULE) && role !== null && ICAL_ROLES.has(role) ? <a href="/podesavanja/ical">iCal kalendari</a> : null;
}

/** "e-Turista" needs hotel.eturista and a known owner, manager or receptionist (housekeeping sees no guests). */
export function EturistaMenu() {
  const modules = useModules();
  const role = useRole();
  return modules.has(ETURISTA_MODULE) && role !== null && ETURISTA_ROLES.has(role) ? <a href="/eturista">e-Turista</a> : null;
}

/**
 * "Izveštaji" is in the menu for whoever sees at least one report (reportsVisible: the role and the modules decide).
 * While the role is unknown it stays hidden, because the revenue is not for every role; the API refuses what it must.
 */
export function ReportsMenu() {
  const modules = useModules();
  const role = useRole();
  const visible = reportsVisible(role, modules);
  return visible.occupancy || visible.revenue || visible.tax ? <a href="/izvestaji">Izveštaji</a> : null;
}

/** "Firme" needs hotel.b2b and a role that manages companies (owner, manager; @Roles in hotel-api). */
export function CompaniesMenu() {
  const modules = useModules();
  const role = useRole();
  return modules.has('hotel.b2b') && role !== null && SETTINGS_ROLES.has(role) ? <a href="/firme">Firme</a> : null;
}

/**
 * "Korisnici" needs hotel.core and a known owner or manager (@Roles on /users in hotel-api); hidden until the role
 * is known, like "Firme": the list of accounts is not for every role.
 */
export function UsersMenu() {
  const modules = useModules();
  const role = useRole();
  return modules.has('hotel.core') && role !== null && SETTINGS_ROLES.has(role) ? <a href="/podesavanja/korisnici">Korisnici</a> : null;
}

/**
 * Menu entries of the business day and the business settings. Each is hidden
 * only for a role known to lack the right (housekeeping has no business day;
 * the settings are owner and manager, as @Roles in hotel-api); until the role
 * is known they stay and the API still refuses what it must. "MCP ključevi" is
 * the exception: shown only once the role is known to be owner.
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
          <a href="/podesavanja/licenca">Licenca</a>
        </>
      )}
      {/* Owner only (@Roles('owner') on /mcp-keys), and hidden until the role is known: the keys are not for every role. */}
      {role === 'owner' && <a href="/podesavanja/mcp-kljucevi">MCP ključevi</a>}
    </>
  );
}
