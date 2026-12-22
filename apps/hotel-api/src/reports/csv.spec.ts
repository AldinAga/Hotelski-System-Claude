import { formatMinor, toCsv, type CsvCell } from './csv';

const text = (v: string): CsvCell => ({ k: 'text', v });
const BOM = '\uFEFF';
/** The one cell of a one-column file, without BOM and CRLF. */
const cellOf = (c: CsvCell) => toCsv(['H'], [[c]]).slice(BOM.length).split('\r\n')[1];

describe('csv', () => {
  it('tekst =HYPERLINK("http://x","y") dobija prefiks \'', () => {
    expect(cellOf(text('=HYPERLINK("http://x","y")'))).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
  });

  it('+1, -2+3, @SUM(1), tab, CR i razmak pa znak dobijaju prefiks', () => {
    for (const v of ['+1', '-2+3', '@SUM(1)', '\t=1', '\r=1', ' =1', "+cmd|' /C calc'!A0"]) {
      expect(cellOf(text(v))).toMatch(/^"'/);
    }
  });

  it('običan tekst ne dobija prefiks', () => {
    expect(cellOf(text('A-1'))).toBe('"A-1"');
    expect(cellOf(text('Tip A'))).toBe('"Tip A"');
  });

  it('negativan iznos -5 minor je -0,05 bez prefiksa i bez navodnika', () => {
    expect(cellOf({ k: 'minor', v: -5 })).toBe('-0,05');
  });

  it('tekst "-5" postaje "\'-5"', () => {
    expect(cellOf(text('-5'))).toBe(`"'-5"`);
  });

  it('navodnik se udvostručuje, ; i novi red ne razbijaju red', () => {
    const out = toCsv(['H1', 'H2'], [[text('a;b "c"\nd\r\ne'), { k: 'int', v: 7 }]]);
    const lines = out.slice(BOM.length).split('\r\n');
    expect(lines).toEqual(['"H1";"H2"', '"a;b ""c"" d e";7', '']);
  });

  it('izlaz počinje BOM-om i svaki red se završava CRLF', () => {
    const out = toCsv(['A'], [[text('x')], [text('y')]]);
    expect(out.startsWith(BOM)).toBe(true);
    expect(out.slice(BOM.length)).toBe('"A"\r\n"x"\r\n"y"\r\n');
  });

  it('bp 6364 je 63,64, bp null je prazna ćelija, prazan red je prazan red', () => {
    const out = toCsv(['A', 'B'], [[{ k: 'bp', v: 6364 }, { k: 'bp', v: null }], []]);
    expect(out.slice(BOM.length)).toBe('"A";"B"\r\n63,64;\r\n\r\n');
  });

  it('formatMinor: decimalni zarez bez float aritmetike', () => {
    expect(formatMinor(100)).toBe('1,00');
    expect(formatMinor(123456)).toBe('1234,56');
    expect(formatMinor(123456789012)).toBe('1234567890,12');
    expect(formatMinor(0)).toBe('0,00');
    expect(formatMinor(-5)).toBe('-0,05');
    expect(formatMinor(-110_000)).toBe('-1100,00');
  });
});
