import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * jsdom applies no stylesheet, so the 375 px rules are pinned in the CSS text itself (like the print tests in
 * document-view.test.tsx). The real layout is confirmed on staging screenshots (scripts/staging-screenshots.mjs).
 */
const css = readFileSync(resolve(__dirname, 'globals.css'), 'utf8');
const calendar = readFileSync(resolve(__dirname, '../components/calendar-grid.tsx'), 'utf8');

/** The body of the first rule whose header is exactly `header` (selector text up to the brace). */
function rule(source: string, header: string): string {
  const at = source.indexOf(`\n${header} {`);
  expect(at, header).toBeGreaterThanOrEqual(0);
  const open = source.indexOf('{', at);
  return source.slice(open + 1, source.indexOf('}', open));
}

/** The body of an @media block, up to its closing brace at the start of a line. */
function media(query: string): string {
  const at = css.indexOf(`@media ${query} {`);
  expect(at, query).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('\n}\n', at));
}

/**
 * Width declarations in px: width or min-width (max-width only caps, so it is fine). Not a media query prelude:
 * `@media (min-width: 720px)` is preceded by "(".
 */
const FIXED_WIDTH = /(?<![-\w(])(min-)?width:\s*(\d+)px/g;

/** Fixed widths wider than a 375 px phone. */
function wideFixedWidths(source: string): string[] {
  return [...source.matchAll(FIXED_WIDTH)].filter((m) => Number(m[2]) > 375).map((m) => m[0]);
}

describe('375 px phone', () => {
  it('form controls are 16 px, so iOS does not zoom on focus (a label is 0.9rem and they inherit it)', () => {
    const controls = rule(css, 'input,\nselect,\ntextarea');
    expect(controls).toMatch(/font:\s*inherit;[\s\S]*font-size:\s*1rem/);
    expect(rule(css, 'label')).toMatch(/font-size:\s*0\.9rem/);
  });

  it('the stack and list grids cannot be widened by a wide child (the 1280 px site preview, a table)', () => {
    expect(rule(css, 'form.stack,\n.stack')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(rule(css, '.list')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });

  it('a booking guarantee choice keeps a 20 px control, not the 100% width of every input', () => {
    expect(rule(css, '.choice input')).toMatch(/width:\s*20px/);
  });

  it('a long word breaks instead of widening the page', () => {
    expect(rule(css, 'body')).toMatch(/overflow-wrap:\s*break-word/);
  });

  it('the close-day dialog scrolls on a short screen, like .modal', () => {
    expect(rule(css, '.dialog-backdrop')).toMatch(/overflow:\s*auto/);
    expect(rule(css, '.dialog')).toMatch(/max-height:\s*calc\(100dvh - 32px\)/);
  });

  it('on a phone the menu entries, chip remove and calendar rows are 44 px touch targets', () => {
    const phone = media('screen and (max-width: 599px)');
    expect(rule(phone, '  .topnav > a,\n  .topnav > .nav-disabled')).toMatch(/min-height:\s*44px/);
    expect(rule(phone, '  .chip-remove')).toMatch(/min-width:\s*44px;\s*min-height:\s*44px/);
    expect(rule(phone, '  .cal-row,\n  .cal-cell,\n  .bar,\n  button.bar')).toMatch(/min-height:\s*44px/);
    expect(rule(phone, '  .board-row a')).toMatch(/min-height:\s*44px/);
    expect(phone).toMatch(/padding-bottom:\s*80px/);
  });

  it('on a phone the status shape of a one-night bar takes no width from the name', () => {
    // A one-night bar is 44 px; inline, the 10 px shape and its 4 px gap left one letter of the name.
    // Mutation: drop position: absolute from .stay-mark in the phone block (back to inline) -> fails.
    const phone = media('screen and (max-width: 599px)');
    const mark = rule(phone, '  .stay-mark');
    expect(mark).toMatch(/position:\s*absolute/);
    expect(mark).toMatch(/margin:\s*0/);
    expect(rule(css, '.bar')).toMatch(/position:\s*relative/);
    const pad = Number(rule(phone, '  .bar.stay').match(/padding:\s*0 (\d+)px/)?.[1]);
    expect(phone).toMatch(/--cal-day-min:\s*44px/);
    // 44 px minus both paddings: room for about 3 letters at 0.8rem plus the ellipsis.
    expect(44 - 2 * pad).toBeGreaterThanOrEqual(32);
    // The shape sits above the vertically centred name: its bottom (top + height) stays in the top 12 px of 44.
    const top = Number(mark.match(/top:\s*(\d+)px/)?.[1]);
    const height = Number(mark.match(/height:\s*(\d+)px/)?.[1]);
    expect(top + height).toBeLessThanOrEqual(12);
    // Wide screens keep it inline beside the name.
    expect(rule(css, '.stay-mark')).toMatch(/flex:\s*none/);
    expect(rule(css, '.stay-mark')).not.toMatch(/position/);
  });

  it('the calendar columns read the variables the phone block sets', () => {
    const phone = media('screen and (max-width: 599px)');
    for (const name of ['--cal-label-max', '--cal-day-min']) {
      expect(calendar, name).toContain(`var(${name},`);
      expect(phone, name).toMatch(new RegExp(`${name}:\\s*\\d+px`));
    }
  });

  it('no fixed width or min-width in the stylesheet is wider than the phone', () => {
    // Controls: the detector fires on a specimen, and not on max-width or a media query prelude.
    const specimen = 'a { width: 400px; } b { min-width: 376px; } c { max-width: 960px; } @media (min-width: 720px) { d { width: 1px; } }';
    expect(wideFixedWidths(specimen)).toEqual(['width: 400px', 'min-width: 376px']);
    const all = [...css.matchAll(FIXED_WIDTH)];
    expect(all.length).toBeGreaterThanOrEqual(10);
    expect(wideFixedWidths(css)).toEqual([]);
  });

  it('the phone rules do not leak into print (an 80 mm roll is narrower than 599 px)', () => {
    expect(css).not.toMatch(/@media \(max-width: 599px\)[^{]*\{[^}]*padding-bottom:\s*80px/);
    expect(css).toMatch(/@media screen and \(max-width: 480px\) \{\s*\.doc:not\(\.doc--thermal\)/);
  });
});
