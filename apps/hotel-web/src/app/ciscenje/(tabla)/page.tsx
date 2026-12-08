import { CleanersPanel } from '@/components/cleaners-panel';
import { HousekeepingBoard } from '@/components/housekeeping-board';

export default function HousekeepingPage() {
  return (
    <main className="wide">
      <h1>Čišćenje</h1>
      <HousekeepingBoard />
      <CleanersPanel />
    </main>
  );
}
