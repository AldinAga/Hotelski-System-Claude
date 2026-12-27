import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';

export default function EturistaLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
