import { fiscalAllowed, nonFiscalAllowed } from './training-mode.service';

describe('nonFiscalAllowed (owner P1)', () => {
  it('an optional property chooses also outside training mode; an obliged one only in training mode', () => {
    // Mutation: return trainingMode && complianceMode === 'optional' (the former rule) -> rows 2 and 3 flip and this fails.
    const table = [
      [true, 'optional', true],
      [false, 'optional', true],
      [true, 'required', true],
      [false, 'required', false],
      [false, 'disabled', false],
      [false, 'invoice_only', false],
      [false, null, false],
    ] as const;
    expect(table.map(([training, mode]) => nonFiscalAllowed(training, mode))).toEqual(table.map(([, , want]) => want));
  });
});

describe('fiscalAllowed (owner P8)', () => {
  it('with a device always; without one only in training mode, where the receipt is a training receipt', () => {
    // Mutation: return deviceAvailable alone -> the training row flips and this fails.
    const table = [
      [false, true, true],
      [true, true, true],
      [true, false, true],
      [false, false, false],
    ] as const;
    expect(table.map(([training, device]) => fiscalAllowed(training, device))).toEqual(table.map(([, , want]) => want));
  });
});
