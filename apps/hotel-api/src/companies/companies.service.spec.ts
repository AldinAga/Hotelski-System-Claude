import { DomainError } from '../common/domain-error';
import { parseCompanyInput } from './companies.service';

const GOOD_PIB = '100002887';

function refusal(body: unknown): DomainError {
  try {
    parseCompanyInput(body);
  } catch (err) {
    return err as DomainError;
  }
  throw new Error('parseCompanyInput accepted the body');
}

describe('parseCompanyInput', () => {
  it('a domestic company with a valid PIB: defaults are RS, 15 days, no SEF', () => {
    expect(parseCompanyInput({ name: '  Alfa d.o.o. ', pib: GOOD_PIB })).toEqual({
      name: 'Alfa d.o.o.',
      pib: GOOD_PIB,
      registryNo: null,
      address: null,
      city: null,
      country: 'RS',
      email: null,
      paymentTermsDays: 15,
      sefEnabled: false,
      note: null,
    });
  });

  it('a PIB with a wrong check digit is 422 validation_failed naming pib', () => {
    const err = refusal({ name: 'Alfa', pib: '100002888' });
    expect([err.status, err.code, err.details]).toEqual([422, 'validation_failed', { field: 'pib' }]);
  });

  it('a PIB that is not nine digits is refused', () => {
    expect(refusal({ name: 'Alfa', pib: '10000288' }).code).toBe('validation_failed');
    expect(refusal({ name: 'Alfa', pib: '10000288a' }).code).toBe('validation_failed');
  });

  it('a domestic company without PIB is refused, a foreign one is not', () => {
    expect(refusal({ name: 'Alfa' }).details).toEqual({ field: 'pib' });
    expect(refusal({ name: 'Alfa', country: 'rs', pib: '   ' }).details).toEqual({ field: 'pib' });
    expect(parseCompanyInput({ name: 'Beta GmbH', country: 'de' })).toMatchObject({ country: 'DE', pib: null });
  });

  it('a foreign company that gives a PIB still has it checked', () => {
    expect(refusal({ name: 'Beta GmbH', country: 'DE', pib: '100002888' }).details).toEqual({ field: 'pib' });
  });

  it('refuses a blank name, a bad country, e-mail, terms and SEF flag', () => {
    const bad: Array<[object, string]> = [
      [{ name: ' ', pib: GOOD_PIB }, 'name'],
      [{ name: 'A', pib: GOOD_PIB, country: 'SRB' }, 'country'],
      [{ name: 'A', pib: GOOD_PIB, email: 'nije-mejl' }, 'email'],
      [{ name: 'A', pib: GOOD_PIB, paymentTermsDays: -1 }, 'paymentTermsDays'],
      [{ name: 'A', pib: GOOD_PIB, paymentTermsDays: 1.5 }, 'paymentTermsDays'],
      [{ name: 'A', pib: GOOD_PIB, sefEnabled: 'yes' }, 'sefEnabled'],
    ];
    for (const [body, field] of bad) expect(refusal(body).details).toEqual({ field });
  });
});
