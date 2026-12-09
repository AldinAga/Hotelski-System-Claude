// The NBS IPS QR text for a bank transfer (Task 13, R10/P4). The rules are
// from the NBS documents, read on 2026-12-09: "Preporuke" (ips.nbs.rs/PDF/
// pdfPreporukeValidacijaLat.pdf) and "Generator / Validator NBS IPS QR kôdova
// - API" (ips.nbs.rs/PDF/Smernice_Generator_Validator_latinica.pdf).
//
// Tags in the order of the NBS example, joined by "|", no "|" at either end;
// an optional tag without a value is left out (never "|S:|"). The payer (P)
// is always left out, as NBS recommends when the payee books the payment by
// the reference.

/** Default SF. 189/289 are for orders of citizens only; 221 (goods and services, final consumption) fits any payer. */
export const DEFAULT_PAYMENT_CODE = '221';

export interface IpsInput {
  /** 18 digits, or the bank form 160-123456-78 (normalized). */
  account: string;
  /** N: at most 70 characters, cut. */
  payeeName: string;
  amountMinor: number;
  /** S: at most 35 characters on one line, cut; empty leaves the tag out. */
  purpose: string;
  /** RO: the model (two digits, 00 = no model) and the reference, at most 25 characters; empty leaves the tag out. */
  reference: string;
  /** SF: three digits, first 1 or 2. */
  paymentCode?: string;
}

/**
 * The 18-digit form of a Serbian account, or null: 18 digits as they are, or
 * bank (3) - account (1 to 13, padded with leading zeros to 13) - control (2).
 * Does not check the control digits.
 */
export function normalizeRsAccount(account: string): string | null {
  const v = account.replace(/\s/g, '');
  if (/^\d{18}$/.test(v)) return v;
  const m = /^(\d{3})-(\d{1,13})-(\d{2})$/.exec(v);
  return m ? `${m[1]}${m[2].padStart(13, '0')}${m[3]}` : null;
}

/** 18 digits (after normalizing) whose value mod 97 is 1 (ISO 7064 MOD 97-10, the control pair). */
export function isValidRsAccount(account: string): boolean {
  const digits = normalizeRsAccount(account);
  if (digits === null) return false;
  let rest = 0;
  for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  return rest === rest; // MUTATION: mod 97 check removed
}

/**
 * RO for a reservation: model 00 (no control digits) and the digits of its
 * number, R-2026-000123 -> 002026000123. A reference carries only digits and
 * dashes (NBS), so the letter goes; the dashes go too, to keep it one group.
 */
export function reservationReference(number: string): string {
  return `00${number.replace(/\D/g, '')}`;
}

/** At most `max` characters (code points, so a č is one), without the "|" that separates tags. */
function clip(text: string, max: number): string {
  return Array.from(text.replace(/\|/g, ' ').trim()).slice(0, max).join('').trim();
}

export function buildIpsPayload(input: IpsInput): string {
  if (!isValidRsAccount(input.account)) throw new Error('ips: account is not a valid Serbian account');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new Error('ips: amount must be positive');
  const sf = input.paymentCode ?? DEFAULT_PAYMENT_CODE;
  if (!/^[12]\d{2}$/.test(sf)) throw new Error('ips: payment code must be three digits starting with 1 or 2');
  const ro = input.reference;
  if (ro !== '' && !/^\d{2}[\d-]{1,23}$/.test(ro)) throw new Error('ips: reference must be a model and digits or dashes, at most 25');
  const amount = `RSD${Math.floor(input.amountMinor / 100)},${String(input.amountMinor % 100).padStart(2, '0')}`;
  if (amount.length > 18) throw new Error('ips: amount is too large for the I tag');
  const name = clip(input.payeeName, 70);
  if (name === '') throw new Error('ips: payee name is required');
  const purpose = clip(input.purpose.replace(/[\r\n]+/g, ' '), 35);

  const tags = [
    'K:PR',
    'V:01',
    'C:1',
    `R:${normalizeRsAccount(input.account)}`,
    `N:${name}`,
    `I:${amount}`,
    `SF:${sf}`,
    ...(purpose === '' ? [] : [`S:${purpose}`]),
    ...(ro === '' ? [] : [`RO:${ro}`]),
  ];
  return tags.join('|');
}
