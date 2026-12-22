export type CsvCell =
  | { k: 'text'; v: string }
  | { k: 'minor'; v: number }
  | { k: 'int'; v: number }
  | { k: 'bp'; v: number | null };

/** 123456 -> '1234,56'; -5 -> '-0,05'. Integer arithmetic only. */
export function formatMinor(minor: number): string {
  const abs = Math.abs(minor);
  return `${minor < 0 ? '-' : ''}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}

/** Spreadsheets run text that starts with one of these as a formula (the names of units and types are typed by users). */
const FORMULA_START = /^[ \t]*[=+\-@]/;

function textCell(raw: string): string {
  const flat = raw.replace(/\r\n|\r|\n/g, ' ');
  const guarded = FORMULA_START.test(flat) || /^[\t\r]/.test(raw) ? `'${flat}` : flat;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function cell(c: CsvCell): string {
  switch (c.k) {
    case 'text':
      return textCell(c.v);
    case 'minor':
      return formatMinor(c.v);
    case 'int':
      return String(c.v);
    case 'bp':
      return c.v === null ? '' : formatMinor(c.v);
  }
}

/** UTF-8 with a BOM, ';' between cells, CRLF after every row, text always in quotes; an empty row is an empty line. */
export function toCsv(header: string[], rows: CsvCell[][]): string {
  const lines = [header.map((h) => textCell(h)).join(';'), ...rows.map((r) => r.map(cell).join(';'))];
  return `\uFEFF${lines.map((l) => `${l}\r\n`).join('')}`;
}
