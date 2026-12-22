import { DomainError } from '../common/domain-error';
import { eachDay, periodOf, reportRange, REPORT_MAX_DAYS } from './report-range';

function thrown(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (err) {
    return err as DomainError;
  }
  throw new Error('expected a DomainError, nothing was thrown');
}

describe('report range', () => {
  it('366 dana prolazi, 367 je 422 range_too_long', () => {
    expect(REPORT_MAX_DAYS).toBe(366);
    expect(reportRange('2026-01-01', '2027-01-02')).toEqual({ from: '2026-01-01', to: '2027-01-02', days: 366 });
    const err = thrown(() => reportRange('2026-01-01', '2027-01-03'));
    expect([err.status, err.code]).toEqual([422, 'range_too_long']);
  });

  it('to <= from je 422 validation_failed', () => {
    for (const to of ['2026-11-02', '2026-11-01']) {
      const err = thrown(() => reportRange('2026-11-02', to));
      expect([err.status, err.code]).toEqual([422, 'validation_failed']);
    }
  });

  it('neispravan datum 2026-02-30 je 422', () => {
    const err = thrown(() => reportRange('2026-02-30', '2026-03-05'));
    expect([err.status, err.code]).toEqual([422, 'validation_failed']);
    expect(thrown(() => reportRange(undefined, '2026-03-05')).status).toBe(422);
  });

  it('eachDay(2026-02-27, 2026-03-02) daje 3 dana i prelazi mesec', () => {
    expect(eachDay('2026-02-27', '2026-03-02')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
  });

  it("periodOf('2026-11-17', 'month') je '2026-11-01'", () => {
    expect(periodOf('2026-11-17', 'month')).toBe('2026-11-01');
    expect(periodOf('2026-11-17', 'day')).toBe('2026-11-17');
  });
});
