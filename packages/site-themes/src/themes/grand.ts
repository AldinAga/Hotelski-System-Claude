import type { HeroLayout } from '../context';

/**
 * Grand: a classic city hotel. Full-bleed photo under the hero with the text
 * centred on a dark veil, quiet uppercase navigation, centred section titles.
 */
export const GRAND: { hero: HeroLayout; css: string } = {
  hero: 'full',
  css: `
.hs-grand { --hs-bg: #faf8f4; --hs-radius: 2px; }
.hs-grand .hs-nav a, .hs-grand .hs-button { text-transform: uppercase; letter-spacing: 0.14em; font-size: 0.8125rem; }
.hs-grand .hs-title { text-align: center; }
.hs-grand .hs-title::after { content: ""; display: block; width: 56px; height: 2px; margin: 0.5em auto 0; background: var(--hs-accent); }
.hs-grand .hs-block:not(.hs-feature):not(.hs-split) .hs-prose { margin-inline: auto; text-align: center; }
.hs-grand .hs-hero-full { display: grid; min-height: min(88vh, 860px); background: var(--hs-primary); color: #ffffff; }
.hs-grand .hs-hero-full > * { grid-area: 1 / 1; }
.hs-grand .hs-hero-full .hs-hero-media { position: relative; }
.hs-grand .hs-hero-full .hs-hero-media::after { content: ""; position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.6)); }
.hs-grand .hs-hero-text { align-self: end; justify-self: center; text-align: center; padding: clamp(32px, 8vw, 96px) var(--hs-gap); max-width: 900px; }
.hs-grand .hs-hero-sub { margin-inline: auto; }
.hs-grand .hs-hero-plain { color: var(--hs-on-primary); }
.hs-grand .hs-quotes blockquote { font-style: italic; }
`,
};
