import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { viewport } from './layout';

/*
 * The reception app follows the device theme (prefers-color-scheme), with no switch of its own. jsdom applies no
 * stylesheet, so the theme is pinned in the CSS text (like mobile-375.test.ts and the print tests in
 * document-view.test.tsx). The contrast ratios are in the comment above the dark block in globals.css; the look
 * itself is checked on staging screenshots (scripts/staging-screenshots.mjs) with prefers-color-scheme: dark.
 */
const SRC = resolve(__dirname, '..');
const css = readFileSync(resolve(__dirname, 'globals.css'), 'utf8');
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Custom properties and their values in a block body. */
function props(body: string): Map<string, string> {
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** Bodies of the top-level :root rules (column 0, outside any @media): the light tokens. */
function lightTokens(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of source.matchAll(/(?:^|\n):root \{([^}]*)\}/g)) for (const [k, v] of props(m[1])) out.set(k, v);
  return out;
}

/** Every @media block whose query mentions prefers-color-scheme: dark, with its query and its body. */
function darkBlocks(source: string): { query: string; body: string }[] {
  return [...source.matchAll(/\n@media ([^{]*prefers-color-scheme: dark[^{]*) \{/g)].map((m) => {
    const start = (m.index ?? 0) + m[0].length;
    return { query: m[1], body: source.slice(start, source.indexOf('\n}\n', start)) };
  });
}

/** The :root tokens a dark block sets (nested, indented). */
function darkTokens(blocks: { body: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const b of blocks) for (const m of b.body.matchAll(/\n\s+:root \{([^}]*)\}/g)) for (const [k, v] of props(m[1])) out.set(k, v);
  return out;
}

/** Tokens that keep their light value in dark, on purpose. */
const SAME_IN_DARK: Record<string, string> = {
  '--p-ease-out': 'a timing curve, not a colour',
  '--doc-paper': 'the document is paper: light on screen in both themes, as it prints',
  '--doc-ink': 'paper (see --doc-paper)',
  '--doc-ink-soft': 'paper (see --doc-paper)',
  '--doc-label': 'paper (see --doc-paper)',
  '--doc-note-bg': 'paper (see --doc-paper)',
  '--doc-rule': 'paper (see --doc-paper)',
};

const COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(|\b(?:white|black)\b/g;

/**
 * Colour literals outside a token, as "selector | property | literal". A token declaration (--x) is where a colour
 * belongs; box-shadow is a tint of black or white that reads in both themes and carries no text or state.
 */
function strayColours(source: string): string[] {
  const out: string[] = [];
  const plain = source.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = rule[1].trim().replace(/\s+/g, ' ');
    for (const decl of rule[2].split(';')) {
      const at = decl.indexOf(':');
      if (at < 0) continue;
      const prop = decl.slice(0, at).trim();
      if (prop.startsWith('--') || prop === 'box-shadow') continue;
      for (const lit of decl.slice(at + 1).match(COLOUR) ?? []) out.push(`${selector} | ${prop} | ${lit}`);
    }
  }
  return out;
}

/** Literal colours that stay, each with its reason. */
const ALLOWED_CSS: Record<string, string> = {
  '.qr | background | #fff': 'a QR code is scanned on a white quiet zone in both themes, never inverted',
  '.portal-card::before | background | rgba(': 'the specular rim of the portal glass (white light on the edge)',
  '.portal-card::before | -webkit-mask | #000': 'a mask: only its alpha counts, not its colour',
  '.modal-backdrop | background | rgba(': 'a scrim dims whatever is behind it, in both themes',
  '.dialog-backdrop | background | rgba(': 'a scrim (see .modal-backdrop)',
  'html, body | background | #ffffff': 'print: the page is always white paper',
};

/** Literal colours in components (inline styles, SVG), file relative to src with "/". */
const ALLOWED_TSX: Record<string, string> = {
  'components/device-preview.tsx | #d0d5dd': 'frame around the site preview iframe; the hotel site inside is light',
  'app/layout.tsx | #f6f7f9': 'theme colour = light --bg (checked below)',
  'app/layout.tsx | #12161c': 'theme colour = dark --bg (checked below)',
};

function tsxFiles(dir = SRC, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) tsxFiles(join(dir, entry.name), found);
    else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) found.push(join(dir, entry.name));
  }
  return found;
}

// shortcut: a "#140"-style issue number in a comment also matches; add it to ALLOWED_TSX or strip comments if it happens.
const HEX_IN_CODE = /(?<![\w&])#[0-9a-fA-F]{6}\b|(?<![\w&])#[0-9a-fA-F]{3}\b(?![\w-])|\b(?:rgba?|hsla?)\(/g;

describe('dark theme follows the device', () => {
  const blocks = darkBlocks(bare);
  const app = blocks.find((b) => /\n\s+:root \{[^}]*--bg:/.test(b.body));

  it('a dark block sets the app tokens and color-scheme: dark, on screen only', () => {
    // Mutation: drop the app's @media (prefers-color-scheme: dark) block, or its color-scheme line -> fails.
    expect(app, 'a prefers-color-scheme: dark block that sets --bg').toBeDefined();
    expect(app!.body).toMatch(/:root \{[^}]*color-scheme:\s*dark/);
    // Mutation: write @media (prefers-color-scheme: dark) without "screen and" -> a dark device prints dark tokens.
    expect(app!.query).toBe('screen and (prefers-color-scheme: dark)');
    // Tokens only (and the portal's color-scheme, whose base rule comes before it). A rule would lose to the same
    // selector further down. Mutation: add `.modal { ... }` to any dark block -> fails.
    for (const b of blocks) expect(b.body.replace(/\n\s+(?::root|\.portal) \{[^}]*\}/g, '').trim(), b.query).toBe('');
    expect(lightTokens(bare).get('--bg'), 'the light :root keeps its tokens').toBe('#f6f7f9');
    expect(bare).toMatch(/(?:^|\n):root \{[^}]*color-scheme:\s*light/);
  });

  it('every light token has a dark value, or is on the list of tokens that stay the same', () => {
    const light = lightTokens(bare);
    const dark = darkTokens(blocks);
    expect(light.size).toBeGreaterThanOrEqual(40);
    // Mutation: add a light token without a dark value (or drop one from the dark block) -> listed here.
    const missing = [...light.keys()].filter((k) => !dark.has(k) && !(k in SAME_IN_DARK));
    expect(missing).toEqual([]);
    // A dark value equal to the light one belongs on the list, with a reason.
    const unchanged = [...dark].filter(([k, v]) => light.get(k) === v).map(([k]) => k);
    expect(unchanged).toEqual([]);
    // The list is not stale, and a listed token really keeps its light value.
    for (const k of Object.keys(SAME_IN_DARK)) {
      expect(light.has(k), k).toBe(true);
      expect(dark.has(k), k).toBe(false);
    }
    // No dark token without a light one (a typo would silently do nothing).
    expect([...dark.keys()].filter((k) => !light.has(k))).toEqual([]);
  });

  it('print stays light: the print block reads no token and no dark block reaches print', () => {
    const at = css.lastIndexOf('@media print {');
    const print = css.slice(at, css.indexOf('\n}\n', at));
    expect(print).toMatch(/background:\s*#ffffff\s*!important/);
    expect(print).not.toMatch(/var\(--/);
    expect(print).not.toMatch(/prefers-color-scheme/);
    // The document keeps its paper tokens, set only in the light :root.
    for (const k of ['--doc-paper', '--doc-ink']) expect(darkTokens(blocks).has(k), k).toBe(false);
    expect(css).toMatch(/\n\.doc \{[^}]*background:\s*var\(--doc-paper\);[^}]*color:\s*var\(--doc-ink\)/);
  });

  it('the stylesheet has no colour literal outside a token but the listed ones', () => {
    // Controls: the detector fires on a specimen and skips tokens and shadows.
    const specimen = 'a { color: #123456; --x: #fff; box-shadow: 0 0 2px rgba(0, 0, 0, 0.2); } b { background: rgb(1, 2, 3); }';
    expect(strayColours(specimen)).toEqual(['a | color | #123456', 'b | background | rgb(']);
    // Mutation: put back `background: #157347` on .bar.stay.status-in_house (or any literal) -> listed here.
    const stray = strayColours(css).filter((s) => !(s in ALLOWED_CSS));
    expect(stray).toEqual([]);
    for (const key of Object.keys(ALLOWED_CSS)) expect(strayColours(css), key).toContain(key);
  });

  it('components carry no colour literal but the listed ones (inline styles and SVG use tokens or currentColor)', () => {
    const files = tsxFiles();
    expect(files.length).toBeGreaterThan(50);
    expect('x { border: "1px solid #d0d5dd" } &#123;'.match(HEX_IN_CODE)).toEqual(['#d0d5dd']);
    const found: string[] = [];
    for (const file of files) {
      const name = relative(SRC, file).split(sep).join('/');
      for (const lit of readFileSync(file, 'utf8').match(HEX_IN_CODE) ?? []) found.push(`${name} | ${lit}`);
    }
    expect(found.filter((f) => !(f in ALLOWED_TSX))).toEqual([]);
    for (const key of Object.keys(ALLOWED_TSX)) expect(found, key).toContain(key);
  });

  describe('contrast of the tokens that carry a11y fixes (WCAG 2.x formula, values read from globals.css)', () => {
    const light = lightTokens(bare);
    const themes = { light, dark: new Map([...light, ...darkTokens(blocks)]) };

    function luminance(hex: string): number {
      expect(hex, 'a 6-digit hex token').toMatch(/^#[0-9a-f]{6}$/i);
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    function ratio(a: string, b: string): number {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    }

    it('the formula itself: black on white is 21:1, a colour on itself 1:1', () => {
      expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 5);
      expect(ratio('#1f5fbf', '#1f5fbf')).toBe(1);
      // A known pair from the earlier report: --muted on --surface (light) is 5.82:1.
      expect(ratio('#5b6676', '#ffffff')).toBeCloseTo(5.82, 2);
    });

    // [what, foreground token, background token, threshold]
    const PAIRS: [string, string, string, number][] = [
      // Mutation: put back light --field-border: #d9dee5 -> 1.35:1 and 1.26:1, both fail.
      ['field border on a field', '--field-border', '--surface', 3],
      ['field border on the page', '--field-border', '--bg', 3],
      // Mutation: set --moved-out-bg to --accent's value and keep the dark text -> fails in light.
      ['moved-out bar text', '--moved-out-text', '--moved-out-bg', 4.5],
      ['moved-out dashed edge (currentColor) against the cell', '--moved-out-text', '--surface', 3],
      // Mutation: set dark --moved-out-conflict-ring back to #5a0b06 (the old --conflict-ring) -> 1.23:1 and 1.15:1, both fail.
      ['iCal conflict ring on a moved-out bar, against its fill', '--moved-out-conflict-ring', '--moved-out-bg', 3],
      ['iCal conflict ring on a moved-out bar, against the cell', '--moved-out-conflict-ring', '--surface', 3],
      ['expected bar text and its mark', '--accent-text', '--accent', 4.5],
      ['in-house bar text and its mark', '--accent-text', '--in-house', 4.5],
    ];
    for (const [theme, tokens] of Object.entries(themes)) {
      it.each(PAIRS)(`${theme}: %s (%s on %s) is at least %s:1`, (_what, fg, bg, min) => {
        expect(ratio(tokens.get(fg)!, tokens.get(bg)!)).toBeGreaterThanOrEqual(min);
      });
    }

    it('the moved-out bar has its own colours, never opacity (opacity took light text to 2.7:1)', () => {
      // Mutation: put back `opacity: var(--moved-out-opacity)` on .bar.stay.moved-out -> fails.
      const rule = css.match(/\n\.bar\.stay\.moved-out \{([^}]*)\}/)?.[1] ?? '';
      expect(rule).toMatch(/background:\s*var\(--moved-out-bg\)/);
      expect(rule).toMatch(/color:\s*var\(--moved-out-text\)/);
      expect(rule).not.toMatch(/opacity/);
      expect(bare).not.toMatch(/--moved-out-opacity/);
      // Mutation: drop the .moved-out.ical-conflict rule (back to --conflict-ring, 1.23:1 in dark) -> fails.
      expect(css).toMatch(/\n\.bar\.stay\.moved-out\.ical-conflict \{[^}]*box-shadow:\s*inset 0 0 0 3px var\(--moved-out-conflict-ring\)/);
      // Before .bar.cont-* at lower specificity, so a "continues" edge keeps its 3px --text side.
      expect(css.indexOf('\n.bar.moved-out {')).toBeGreaterThan(0);
      expect(css.indexOf('\n.bar.moved-out {')).toBeLessThan(css.indexOf('\n.bar.cont-before {'));
    });

    it('fields use --field-border, cards keep the decorative --line', () => {
      expect(css).toMatch(/\ninput,\nselect,\ntextarea \{[^}]*border:\s*1px solid var\(--field-border\)/);
      expect(css).toMatch(/\n\.card \{[^}]*border:\s*1px solid var\(--line\)/);
      expect(light.get('--line')).toBe('#d9dee5');
    });
  });

  it('the root viewport declares light and dark, with a theme colour for each from the --bg tokens', () => {
    // Mutation: drop colorScheme from the viewport in layout.tsx -> fails.
    expect(viewport.colorScheme).toBe('light dark');
    const theme = viewport.themeColor as { media: string; color: string }[];
    expect(theme).toEqual([
      { media: '(prefers-color-scheme: light)', color: lightTokens(bare).get('--bg') },
      { media: '(prefers-color-scheme: dark)', color: darkTokens(app ? [app] : []).get('--bg') },
    ]);
  });
});
