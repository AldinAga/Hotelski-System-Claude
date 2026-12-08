import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { portalViewport } from '@/components/portal-viewport';

// A cleaner's link: no menu and no session, so no AppShell (the staff board is
// in the (tabla) group next to this folder). The token is the credential, so the
// page is not indexed and the address is not passed on as a referrer.
export const metadata: Metadata = {
  title: 'Čišćenje – Recepcija',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};
export const viewport: Viewport = portalViewport;

export default function CleanerLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
