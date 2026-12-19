import { afterEach, describe, expect, it } from 'vitest';
import { brandStyle } from '@/lib/brand-style';
import { BOOKING_CSS } from './booking-css';

/** Every style rule of the sheet, media rules opened. */
function styleRules(sheet: CSSStyleSheet): CSSStyleRule[] {
  const out: CSSStyleRule[] = [];
  const walk = (rules: CSSRuleList) => {
    for (const r of Array.from(rules)) {
      if ('selectorText' in r) out.push(r as CSSStyleRule);
      else if ('cssRules' in r) walk((r as CSSMediaRule).cssRules);
    }
  };
  walk(sheet.cssRules);
  return out;
}

/** The properties the booking stylesheet sets on `el`, in any state (hover, focus, disabled). */
function propertiesOn(el: Element): string[] {
  const sheet = document.styleSheets[0] as CSSStyleSheet;
  const props: string[] = [];
  for (const rule of styleRules(sheet)) {
    for (const raw of rule.selectorText.split(',')) {
      if (raw.includes('::')) continue; // pseudo-elements are not the element
      const sel = raw.trim().replace(/:(focus-visible|focus|hover|disabled)/g, '');
      if (sel && el.matches(sel)) for (let i = 0; i < rule.style.length; i++) props.push(rule.style[i]);
    }
  }
  return props;
}

/** Prefixes of what would restyle a button (shorthands may come expanded: border-top-width, …). */
const STYLED = ['background', 'color', 'border', 'padding', 'min-height', 'outline', 'font', 'cursor', 'opacity'];
const styled = (props: string[]) => props.filter((p) => STYLED.some((s) => p.startsWith(s)));

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('booking page stylesheet', () => {
  it('Back to top (.hotel-btt) gets none of the button rules of .bk, so its own style and focus ring hold', () => {
    const style = document.createElement('style');
    style.textContent = BOOKING_CSS;
    document.head.appendChild(style);
    document.body.innerHTML = '<div class="bk"><button type="button" id="plain">x</button><button type="button" class="hotel-btt" id="btt">^</button></div>';

    // Positive control: an ordinary button of the page is styled, outline included.
    const plain = propertiesOn(document.getElementById('plain')!);
    for (const s of ['border', 'background', 'min-height', 'outline']) expect([s, plain.some((p) => p.startsWith(s))]).toEqual([s, true]);

    const btt = propertiesOn(document.getElementById('btt')!);
    expect(styled(btt)).toEqual([]);
  });

  it('the dark scheme keeps its own accent; the brand colour only feeds the light one', () => {
    const light = /^\.bk \{([^}]*)\}/m.exec(BOOKING_CSS)![1];
    expect(light).toContain('--bk-accent: var(--bk-brand, #1f4e5f);');
    const dark = /@media \(prefers-color-scheme: dark\) \{\s*\.bk \{([^}]*)\}/.exec(BOOKING_CSS)![1];
    expect(dark).toMatch(/--bk-accent: #[0-9a-f]{6};/);
    expect(dark).toMatch(/--bk-accent-fg: #[0-9a-f]{6};/);
    expect(dark).not.toContain('--bk-brand');
  });
});

describe('brandStyle', () => {
  const site = (primary: string) => ({ live: { brand: { colors: { primary, accent: '#000000' } } } }) as unknown as Parameters<typeof brandStyle>[0];

  it('sets --bk-brand (never --bk-accent, which the dark scheme must keep), with a readable text colour', () => {
    expect(brandStyle(site('#0b3d2e'))).toEqual({ '--bk-brand': '#0b3d2e', '--bk-brand-fg': '#ffffff' });
    expect(brandStyle(site('#c2410c'))).toEqual({ '--bk-brand': '#c2410c', '--bk-brand-fg': '#ffffff' });
  });

  it('a colour under 3:1 against the light background, or not a #rrggbb colour, keeps the page accent', () => {
    expect(brandStyle(site('#f2d16b'))).toBeUndefined();
    expect(brandStyle(site('red; --x: 1'))).toBeUndefined();
    expect(brandStyle(null)).toBeUndefined();
  });
});
