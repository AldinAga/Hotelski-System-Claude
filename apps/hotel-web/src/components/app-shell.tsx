import type { ReactNode } from 'react';
import { BackToTop } from './back-to-top';
import { LicenceBanner, LicenceStatusProvider } from './licence-banner';
import { BusinessMenu, CompaniesMenu, EturistaMenu, HousekeepingMenu, IcalMenu, MaintenanceMenu, OnlineMenu, PosMenu, ReportsMenu, ReservationsMenu, UsersMenu } from './nav-links';
import { NewReservationLink } from './new-reservation-link';
import { SignOutButton } from './sign-out-button';
import { SkipLink } from './skip-link';

/** Top navigation, licence banner and back-to-top button of every signed-in screen. */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <LicenceStatusProvider>
      <SkipLink />
      <nav className="topnav" aria-label="Glavni meni">
        <a href="/kalendar">Kalendar</a>
        <ReservationsMenu />
        <EturistaMenu />
        <NewReservationLink />
        <a href="/podesavanja/jedinice">Jedinice</a>
        <a href="/podesavanja/cene">Cene</a>
        <HousekeepingMenu />
        <MaintenanceMenu />
        <CompaniesMenu />
        <BusinessMenu />
        <UsersMenu />
        <ReportsMenu />
        <PosMenu />
        <IcalMenu />
        <OnlineMenu />
        <span className="spacer" />
        <SignOutButton />
      </nav>
      <LicenceBanner />
      {children}
      <BackToTop variant="app" />
    </LicenceStatusProvider>
  );
}
