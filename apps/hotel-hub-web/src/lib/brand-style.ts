import type { CSSProperties } from 'react';
import type { ResolvedSite } from './resolve-tenant';

/** WCAG relative luminance of #rrggbb. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
/** The light background of the booking page (booking-css.ts --bk-bg). */
const LIGHT_BG = luminance('#f7f5f2');

/**
 * The hotel's brand colour for the booking page's light scheme (booking-css.ts keeps the dark scheme's own
 * accent), with a text colour that stays readable on it. A colour under 3:1 against the light background would
 * hide the focus ring and the borders, so the page keeps its own accent then.
 */
export function brandStyle(site: Pick<ResolvedSite, 'live'> | null | undefined): CSSProperties | undefined {
  const hex = site?.live?.brand.colors.primary;
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return undefined;
  const l = luminance(hex);
  if (contrast(l, LIGHT_BG) < 3) return undefined;
  return { '--bk-accent': hex, '--bk-accent-fg': contrast(l, 0) > contrast(l, 1) ? '#111111' : '#ffffff' } as CSSProperties;
}
