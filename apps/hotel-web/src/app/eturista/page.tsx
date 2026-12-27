import { EturistaQueue } from '@/components/eturista-queue';

export default function EturistaPage() {
  return (
    <main className="wide">
      <h1 tabIndex={-1}>e-Turista</h1>
      <p className="muted no-print">Lista gostiju za ručni unos na portal e-Turista. Posle unosa označite svakog gosta.</p>
      <EturistaQueue />
    </main>
  );
}
