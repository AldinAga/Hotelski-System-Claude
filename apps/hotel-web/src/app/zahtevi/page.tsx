import { BookingRequestsList } from '@/components/booking-requests-list';

export default function RequestsPage() {
  return (
    <main className="wide">
      <h1>Zahtevi</h1>
      <p className="help">Upiti gostiju sa sajta, widgeta i API-ja. Potvrda pravi rezervaciju; gost dobija odgovor mejlom.</p>
      <BookingRequestsList />
    </main>
  );
}
