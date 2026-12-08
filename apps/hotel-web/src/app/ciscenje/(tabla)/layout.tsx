import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';

// A route group: AppShell wraps /ciscenje (the staff board) but not
// /ciscenje/[token], the cleaner's public page next to it.
export default function HousekeepingLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
