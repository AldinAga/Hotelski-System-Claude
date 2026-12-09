import type { SiteTheme } from '@hotel/hub-protocol';
import type { HeroLayout } from '../context';
import { ATELIER } from '../themes/atelier';
import { GRAND } from '../themes/grand';
import { RETREAT } from '../themes/retreat';
import { BASE_CSS } from './base';

export const THEMES: Record<SiteTheme, { hero: HeroLayout; css: string }> = { grand: GRAND, atelier: ATELIER, retreat: RETREAT };

/** The whole stylesheet of a theme: the shared layout, then the theme. */
export function themeStyles(theme: SiteTheme): string {
  return BASE_CSS + THEMES[theme].css;
}
