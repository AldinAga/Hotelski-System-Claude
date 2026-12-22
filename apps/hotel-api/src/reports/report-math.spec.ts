import { perUnitMinor, ratioBp, safeMinor } from './report-math';

describe('report math', () => {
  it('ratioBp zaokružuje polovinu naviše i vraća null bez imenioca', () => {
    expect(ratioBp(7, 11)).toBe(6364);
    expect(ratioBp(1, 3)).toBe(3333);
    expect(ratioBp(2, 3)).toBe(6667);
    expect(ratioBp(0, 5)).toBe(0);
    expect(ratioBp(5, 0)).toBeNull();
    expect(ratioBp(5, -1)).toBeNull();
    expect(ratioBp(1, 20000)).toBe(1); // 0,5 bp: polovina naviše
  });

  it('perUnitMinor zaokružuje polovinu od nule i vraća null bez jedinica', () => {
    expect(perUnitMinor(1_666_666, 2)).toBe(833_333);
    expect(perUnitMinor(1_666_666, 5)).toBe(333_333);
    expect(perUnitMinor(5, 2)).toBe(3);
    expect(perUnitMinor(-5, 2)).toBe(-3);
    expect(perUnitMinor(1, 0)).toBeNull();
  });

  it('safeMinor prima samo bezbedan ceo broj', () => {
    expect(safeMinor('1000000')).toBe(1_000_000);
    expect(safeMinor('-20000')).toBe(-20_000);
    expect(() => safeMinor('9007199254740993')).toThrow();
    expect(() => safeMinor('')).toThrow();
    expect(() => safeMinor('1.5')).toThrow();
  });
});
