import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';

// The (uredjivanje) group holds the editor screens inside AppShell; the
// full-screen preview of Task 10 lives outside the group (preflight N10).
export default function SiteEditorLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
