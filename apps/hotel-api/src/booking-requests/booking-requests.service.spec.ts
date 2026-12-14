import { offerMessage, waitingMinutes } from './booking-requests.service';

describe('offerMessage', () => {
  it('is the front desk text alone when nothing else is proposed', () => {
    expect(offerMessage('sr', 'Imamo drugu sobu.', {})).toBe('Imamo drugu sobu.');
  });

  it('adds the proposed dates and type in the guest language', () => {
    const p = { arrival: '2026-11-17', departure: '2026-11-19', unitTypeName: 'Apartman' };
    expect(offerMessage('sr', 'Predlažemo:', p)).toBe('Predlažemo:\n\nPredlog: od 17.11.2026. do 19.11.2026., Apartman.');
    expect(offerMessage('en', 'We suggest:', p)).toBe('We suggest:\n\nSuggestion: from 17.11.2026 to 19.11.2026, Apartman.');
    expect(offerMessage('en', 'Other dates:', { arrival: '2026-11-17', departure: '2026-11-19' })).toBe(
      'Other dates:\n\nSuggestion: from 17.11.2026 to 19.11.2026.',
    );
    expect(offerMessage('sr', 'Druga soba:', { unitTypeName: 'Apartman' })).toBe('Druga soba:\n\nPredlog: Apartman.');
  });
});

describe('waitingMinutes', () => {
  const received = new Date('2026-11-02T08:00:00Z');
  it('counts whole minutes to now while open, and to the decision once decided', () => {
    expect(waitingMinutes(received, null, new Date('2026-11-02T10:59:59Z'))).toBe(179);
    expect(waitingMinutes(received, new Date('2026-11-02T08:30:00Z'), new Date('2026-11-03T08:00:00Z'))).toBe(30);
  });
  it('is never negative (a hub clock ahead of ours)', () => {
    expect(waitingMinutes(new Date('2026-11-02T08:05:00Z'), null, received)).toBe(0);
  });
});
