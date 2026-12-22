import { vatOf } from './documents.service';

// vatOf is vat = mulDivRound(sum, rate, 10000 + rate) per rate (preflight F32):
// exact integer arithmetic, rounded half away from zero by @platform/money (2.5 -> 3, -2.5 -> -3),
// and base = sum - vat.

describe('vatOf', () => {
  it('rounds an exact half up: 3 minor units at 20% hold 0.5, which is 1', () => {
    // 3 x 2000 = 6000; 6000 / 12000 = 0.5 exactly.
    expect(vatOf([{ amountMinor: 3, vatRateBp: 2000 }], true)).toEqual([{ rateBp: 2000, baseMinor: 2, vatMinor: 1 }]);
  });

  it('rounds an exact negative half away from zero, so a storno cancels the original: -3 gives VAT -1, base -2', () => {
    expect(vatOf([{ amountMinor: -3, vatRateBp: 2000 }], true)).toEqual([{ rateBp: 2000, baseMinor: -2, vatMinor: -1 }]);
    expect(vatOf([{ amountMinor: 0, vatRateBp: 2000 }], true)).toEqual([{ rateBp: 2000, baseMinor: 0, vatMinor: 0 }]);
  });

  it('rounds once per rate, not per line', () => {
    // Two lines of 3 sum to 6; 6 x 2000 / 12000 = 1 exactly. Rounded per line it would be 1 + 1 = 2.
    expect(
      vatOf(
        [
          { amountMinor: 3, vatRateBp: 2000 },
          { amountMinor: 3, vatRateBp: 2000 },
        ],
        true,
      ),
    ).toEqual([{ rateBp: 2000, baseMinor: 5, vatMinor: 1 }]);
  });

  it('returns the rates in ascending order', () => {
    expect(
      vatOf(
        [
          { amountMinor: 120_000, vatRateBp: 2000 },
          { amountMinor: 1_000_000, vatRateBp: 1000 },
        ],
        true,
      )?.map((v) => v.rateBp),
    ).toEqual([1000, 2000]);
  });

  it('is null for a seller that is not a VAT payer, and when a line has no rate', () => {
    expect(vatOf([{ amountMinor: 100, vatRateBp: 2000 }], false)).toBeNull();
    expect(vatOf([{ amountMinor: 100, vatRateBp: 2000 }, { amountMinor: 100, vatRateBp: null }], true)).toBeNull();
  });
});
