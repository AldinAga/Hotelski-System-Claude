import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { IcalChannelGuide } from './ical-channel-guide';

function article(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 3, name: new RegExp(`^${name}`) });
  return heading.closest('li') as HTMLElement;
}

describe('IcalChannelGuide', () => {
  it('Expedia says the support is not confirmed and sends the owner to Expedia', () => {
    render(<IcalChannelGuide />);
    const expedia = article('Expedia');
    expect(within(expedia).getByText(/iCal podrška nije potvrđena/)).toBeInTheDocument();
    expect(within(expedia).getByText(/Proverite sa Expedia podrškom pre nego što se oslonite na ovo; ako opcija ne postoji, potreban je channel manager/)).toBeInTheDocument();
  });

  it('every channel is marked unverified until the owner has checked it, and carries the delay note', () => {
    render(<IcalChannelGuide />);
    for (const name of ['Airbnb', 'Booking.com', 'Vrbo', 'Expedia']) {
      const a = article(name);
      expect(within(a).getByText('Neprovereno za vaš nalog')).toBeInTheDocument();
      expect(within(a).getByText(/iCal nije trenutan\. Između rezervacije na kanalu i zatvaranja kod drugih prođe od 15 minuta do nekoliko sati; u tom prozoru je moguća dupla rezervacija\./)).toBeInTheDocument();
    }
    // The four channels, plus the note on top of the guide.
    expect(screen.getAllByText(/iCal nije trenutan/)).toHaveLength(5);
  });

  it('Airbnb, Booking.com and Vrbo carry the facts the plan states', () => {
    render(<IcalChannelGuide />);
    expect(within(article('Airbnb')).getByText(/završava na \.ics/)).toBeInTheDocument();
    expect(within(article('Airbnb')).getByText(/do 2 godine unapred/)).toBeInTheDocument();
    expect(within(article('Booking.com')).getByText(/Rates & Availability, pa Calendar, pa Sync calendars/)).toBeInTheDocument();
    expect(within(article('Booking.com')).getByText(/najviše 20 tipova soba i jednu jedinicu po tipu/)).toBeInTheDocument();
    expect(within(article('Vrbo')).getByText(/samo za partnere koji rade na Vrbo kontrolnoj tabli/)).toBeInTheDocument();
  });

  it('says what happens when the channel has no iCal option', () => {
    render(<IcalChannelGuide />);
    expect(screen.getByText(/iCal veza za taj kanal se ne uključuje/)).toBeInTheDocument();
  });
});
