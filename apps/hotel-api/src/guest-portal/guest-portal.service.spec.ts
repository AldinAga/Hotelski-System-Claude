import { DomainError } from '../common/domain-error';
import { parseGuideText } from './guest-portal.service';

describe('parseGuideText (guide and house rules)', () => {
  it('keeps sr and en, trims them, drops empty ones and U+0000', () => {
    expect(parseGuideText({ sr: '  Doručak od 7 do 10. ', en: '' }, 'guide')).toEqual({ sr: 'Doručak od 7 do 10.' });
    expect(parseGuideText({ en: 'Quiet\u0000 hours' }, 'houseRules')).toEqual({ en: 'Quiet hours' });
    expect(parseGuideText(undefined, 'guide')).toEqual({});
  });

  it.each([
    [{ de: 'Frühstück' }, 'guide.de'],
    [{ sr: 42 }, 'guide.sr'],
    [{ sr: 'x'.repeat(20_001) }, 'guide.sr'],
    [['sr'], 'guide'],
    ['tekst', 'guide'],
  ])('refuses %p with the field %s', (value, field) => {
    let err: unknown;
    try {
      parseGuideText(value, 'guide');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).details).toEqual({ field });
  });

  it('20 000 characters is still accepted (the protocol limit)', () => {
    expect(parseGuideText({ sr: 'x'.repeat(20_000) }, 'guide').sr).toHaveLength(20_000);
  });
});
