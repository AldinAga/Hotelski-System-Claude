import { nonFiscalAllowed } from './training-mode.service';

describe('nonFiscalAllowed (stricter rule of the fiscal contract)', () => {
  it('is true only in training mode for a property whose fiscal receipt is optional', () => {
    // Mutation: return trainingMode alone, or complianceMode === 'optional' alone -> one row below flips and this fails.
    const table = [
      [true, 'optional', true],
      [false, 'optional', false],
      [true, 'required', false],
      [true, 'disabled', false],
      [true, 'invoice_only', false],
      [true, null, false],
    ] as const;
    expect(table.map(([training, mode]) => nonFiscalAllowed(training, mode))).toEqual(table.map(([, , want]) => want));
  });
});
