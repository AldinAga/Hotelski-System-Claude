import { ui } from './i18n';

/**
 * The booking button that stays on screen on a phone (hidden from 768 px up,
 * where the header has its own). Back to top moves above it (styles/base.ts).
 */
export function BookingBar({ bookingUrl, lang }: { bookingUrl: string; lang: string }) {
  return (
    <div className="hs-booking-bar">
      <a className="hs-button hs-button-accent" href={bookingUrl}>
        {ui(lang).bookStay}
      </a>
    </div>
  );
}
