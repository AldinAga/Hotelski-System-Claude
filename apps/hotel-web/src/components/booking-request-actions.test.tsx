import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RatePlan } from '@/lib/types';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { BookingRequestActions } from './booking-request-actions';

const ID = '11111111-1111-4111-8111-111111111111';
const PLANS = [{ id: '33333333-3333-4333-8333-333333333333', code: 'BAR', name: { sr: 'Osnovna cena' }, active: true }] as RatePlan[];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('BookingRequestActions', () => {
  it('confirm offers only the guarantees of the settings and waits for a choice', async () => {
    const calls = mockFetch({ [`POST /api/booking-requests/${ID}/confirm`]: { body: { id: ID, status: 'confirmed' } } });
    const onDone = vi.fn();
    render(<BookingRequestActions requestId={ID} guaranteeOptions={['pay_at_hotel', 'bank_transfer']} ratePlans={PLANS} onDone={onDone} />);

    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('value'))).toEqual(['pay_at_hotel', 'bank_transfer']);
    expect(screen.queryByLabelText('Link za plaćanje karticom')).toBeNull();
    const button = screen.getByRole('button', { name: 'Potvrdi' });
    expect(button).toBeDisabled();

    await userEvent.click(screen.getByLabelText('Uplata na račun'));
    await userEvent.click(button);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({ guarantee: 'bank_transfer', ratePlanId: PLANS[0].id });
    expect((post.body as { key: string }).key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('the plan starts on the online plan only while it is active, else on the first active plan', () => {
    const plans = [
      ...PLANS,
      { id: '44444444-4444-4444-8444-444444444444', code: 'WEB', name: { sr: 'Online' }, active: true },
      { id: '55555555-5555-4555-8555-555555555555', code: 'OLD', name: { sr: 'Stara' }, active: false },
    ] as RatePlan[];
    const { unmount } = render(
      <BookingRequestActions requestId={ID} guaranteeOptions={['pay_at_hotel']} ratePlans={plans} publicRatePlanId={plans[1].id} onDone={vi.fn()} />,
    );
    expect(screen.getByLabelText('Cenovnik')).toHaveValue(plans[1].id);
    unmount();
    render(<BookingRequestActions requestId={ID} guaranteeOptions={['pay_at_hotel']} ratePlans={plans} publicRatePlanId={plans[2].id} onDone={vi.fn()} />);
    expect(screen.getByLabelText('Cenovnik')).toHaveValue(PLANS[0].id);
  });

  it('a room taken in the meantime is said in the front desk words', async () => {
    mockFetch({ [`POST /api/booking-requests/${ID}/confirm`]: apiError(409, 'no_availability', 'x', { day: '2026-11-10' }) });
    render(<BookingRequestActions requestId={ID} guaranteeOptions={['pay_at_hotel']} ratePlans={PLANS} onDone={vi.fn()} />);
    // One option: it is the choice already.
    await userEvent.click(screen.getByRole('button', { name: 'Potvrdi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Soba više nije slobodna');
  });
});
