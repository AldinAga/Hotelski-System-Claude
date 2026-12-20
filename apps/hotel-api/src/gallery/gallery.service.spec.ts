import { DomainError } from '../common/domain-error';
import { parseOrder, storageGb } from './gallery.service';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';

function field(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    if (err instanceof DomainError) return [err.status, err.code, err.details];
    throw err;
  }
  return 'no error';
}

describe('parseOrder', () => {
  it('every photo once, in any order, passes as sent', () => {
    expect(parseOrder({ photoIds: [C, A, B] }, [A, B, C])).toEqual([C, A, B]);
  });

  it.each([
    ['a photo missing (added since the list was read)', [A, B]],
    ['a photo too many (deleted since)', [A, B, C, '00000000-0000-4000-8000-00000000000d']],
    ['a photo twice', [A, B, B]],
    ['not a uuid', [A, B, 'c']],
    ['not an array', 'A,B,C'],
  ])('%s: 422 photoIds', (_name, photoIds) => {
    expect(field(() => parseOrder({ photoIds }, [A, B, C]))).toEqual([422, 'validation_failed', { field: 'photoIds' }]);
  });
});

describe('storageGb', () => {
  it('counts every started GiB, so a limit of 1 holds up to exactly 1 GiB', () => {
    expect(storageGb(0)).toBe(0);
    expect(storageGb(1)).toBe(1);
    expect(storageGb(2 ** 30)).toBe(1);
    expect(storageGb(2 ** 30 + 1)).toBe(2);
  });
});
