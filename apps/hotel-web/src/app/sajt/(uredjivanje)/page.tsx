import { PublishPanel } from '@/components/publish-panel';
import { SiteEditor } from '@/components/site-editor';

export default function SitePage() {
  return (
    <main className="wide">
      <h1>Sajt</h1>
      <PublishPanel />
      <SiteEditor />
    </main>
  );
}
