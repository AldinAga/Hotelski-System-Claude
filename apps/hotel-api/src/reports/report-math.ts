/** numerator / denominator in basis points, half up; null without a denominator. Integers only: no float rounding. */
export function ratioBp(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.floor((2 * numerator * 10_000 + denominator) / (2 * denominator));
}

/** totalMinor / units, half away from zero; null without units. */
export function perUnitMinor(totalMinor: number, units: number): number | null {
  if (units <= 0) return null;
  const abs = Math.floor((2 * Math.abs(totalMinor) + units) / (2 * units));
  return totalMinor < 0 ? -abs : abs;
}

/** A bigint column read as text, as a number; throws when it is not a safe integer (as folio's minorFrom). */
export function safeMinor(raw: string): number {
  const n = Number(raw);
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(n)) throw new Error(`reports: amount ${raw} is not a safe integer`);
  return n;
}
