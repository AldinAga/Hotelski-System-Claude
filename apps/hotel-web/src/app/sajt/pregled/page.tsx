import type { Metadata } from 'next';
import { SitePreview } from '@/components/site-preview';

// The editor's iframe: outside the (uredjivanje) group, so no AppShell
// (preflight N10); next.config.ts lets only this path be framed, by this origin.
export const metadata: Metadata = {
  title: 'Pregled sajta',
  robots: { index: false, follow: false },
};

export default function SitePreviewPage() {
  return <SitePreview />;
}
