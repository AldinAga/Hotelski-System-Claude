import { buildIpsPayload, isValidRsAccount, normalizeRsAccount, reservationReference } from './ips-qr';

// Vectors copied from the NBS documents (see ips-qr.ts), not computed by the code under test.
const NBS_TEXT =
  'K:PR|V:01|C:1|R:845000000040484987|N:JP EPS BEOGRAD\r\nBALKANSKA 13|I:RSD3596,13|P:MRĐO MAČKATOVIĆ\r\nŽUPSKA 13\r\nBEOGRAD 6|SF:189|S:UPLATA PO RAČUNU ZA EL. ENERGIJU|RO:97163220000111111111000';
const NBS_PAYER = '|P:MRĐO MAČKATOVIĆ\r\nŽUPSKA 13\r\nBEOGRAD 6';

const base = {
  account: '840-955845-10',
  payeeName: 'Hotel Tara d.o.o.',
  amountMinor: 123_450,
  purpose: 'Uplata za rezervaciju R-2026-000123',
  reference: '002026000123',
};

describe('IPS QR', () => {
  it('the NBS example text, without the payer tag (left out by NBS recommendation)', () => {
    expect(NBS_TEXT).toContain(NBS_PAYER);
    expect(
      buildIpsPayload({
        account: '845000000040484987',
        payeeName: 'JP EPS BEOGRAD\r\nBALKANSKA 13',
        amountMinor: 359_613,
        purpose: 'UPLATA PO RAČUNU ZA EL. ENERGIJU',
        reference: '97163220000111111111000',
        paymentCode: '189',
      }),
    ).toBe(NBS_TEXT.replace(NBS_PAYER, ''));
  });

  it.each([
    ['840-955845-10', '840000000095584510'],
    ['165-55-74', '165000000000005574'],
    ['310-1234567891211-86', '310123456789121186'],
  ])('NBS account %s is written as %s and is valid', (input, written) => {
    expect(normalizeRsAccount(input)).toBe(written);
    expect(isValidRsAccount(input)).toBe(true);
    expect(isValidRsAccount(written)).toBe(true);
    expect(buildIpsPayload({ ...base, account: input })).toContain(`|R:${written}|`);
  });

  it('wrong control digits: false', () => {
    expect(isValidRsAccount('840-955845-11')).toBe(false);
    expect(isValidRsAccount('840000000095584511')).toBe(false);
    expect(isValidRsAccount('845000000040484988')).toBe(false);
    expect(() => buildIpsPayload({ ...base, account: '840-955845-11' })).toThrow('account');
  });

  it('not an account: false', () => {
    for (const a of ['', '84000000009558451', '8400000000955845100', '840-00000009558451-10', '84-955845-10', '840a00000095584510']) {
      expect(isValidRsAccount(a)).toBe(false);
    }
  });

  it('amount 123450 minor gives I:RSD1234,50', () => {
    expect(buildIpsPayload(base)).toContain('|I:RSD1234,50|');
    expect(buildIpsPayload({ ...base, amountMinor: 5 })).toContain('|I:RSD0,05|');
    expect(() => buildIpsPayload({ ...base, amountMinor: 0 })).toThrow('amount');
  });

  it('the reference is the reservation number without dashes, under model 00', () => {
    expect(reservationReference('R-2026-000123')).toBe('002026000123');
    expect(buildIpsPayload({ ...base, reference: reservationReference('R-2026-000123') })).toMatch(/\|RO:002026000123$/);
  });

  it('a name longer than 70 characters is cut to 70', () => {
    const long = 'Č'.repeat(80);
    expect(buildIpsPayload({ ...base, payeeName: long })).toContain(`|N:${'Č'.repeat(70)}|`);
  });

  it('a "|" in a value cannot open a new tag', () => {
    const text = buildIpsPayload({ ...base, payeeName: 'Hotel|SF:999', purpose: 'a|b' });
    expect(text.split('|').map((t) => t.split(':')[0])).toEqual(['K', 'V', 'C', 'R', 'N', 'I', 'SF', 'S', 'RO']);
  });

  it('our whole text: default payment code 221, reference with model 00, nothing at the end', () => {
    expect(buildIpsPayload(base)).toBe(
      'K:PR|V:01|C:1|R:840000000095584510|N:Hotel Tara d.o.o.|I:RSD1234,50|SF:221|S:Uplata za rezervaciju R-2026-000123|RO:002026000123',
    );
  });

  it('empty optional tags are left out, never written empty', () => {
    expect(buildIpsPayload({ ...base, purpose: '', reference: '' })).toBe(
      'K:PR|V:01|C:1|R:840000000095584510|N:Hotel Tara d.o.o.|I:RSD1234,50|SF:221',
    );
  });
});
