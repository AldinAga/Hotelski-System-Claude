import type { HeroLayout } from '../context';

/**
 * Atelier: an editorial boutique hotel. Split hero with oversized type beside
 * the photo, hairlines instead of boxes, square corners, numbered sections.
 */
export const ATELIER: { hero: HeroLayout; css: string } = {
  hero: 'split',
  css: `
.hs-atelier { --hs-bg: #ffffff; --hs-surface: #ffffff; --hs-radius: 0; --hs-line: rgba(28, 29, 31, 0.18); counter-reset: hs-section; }
.hs-atelier .hs-header { border-bottom-color: var(--hs-text); }
.hs-atelier .hs-title { font-size: clamp(2.25rem, 5vw, 4rem); letter-spacing: -0.02em; }
.hs-atelier .hs-block:not(.hs-hero) .hs-title::before {
  counter-increment: hs-section;
  content: counter(hs-section, decimal-leading-zero);
  display: block;
  margin-bottom: 0.6em;
  font-family: var(--hs-font-body);
  font-size: 0.8125rem;
  letter-spacing: 0.16em;
  color: var(--hs-accent);
}
.hs-atelier .hs-hero-split { display: grid; align-items: center; background: var(--hs-bg); }
.hs-atelier .hs-hero-split .hs-hero-text { padding: clamp(40px, 7vw, 96px) var(--hs-gap); }
.hs-atelier .hs-hero-title { font-size: clamp(3rem, 8vw, 7rem); letter-spacing: -0.03em; }
@media (min-width: 900px) {
  .hs-atelier .hs-hero-split { grid-template-columns: 45fr 55fr; min-height: min(86vh, 820px); }
  .hs-atelier .hs-hero-split .hs-hero-media { order: 2; height: 100%; }
  .hs-atelier .hs-hero-split .hs-hero-text { padding-left: max(var(--hs-gap), (100vw - var(--hs-max)) / 2); }
}
.hs-atelier .hs-hero-plain { grid-template-columns: 1fr; border-bottom: 1px solid var(--hs-text); }
.hs-atelier .hs-card { border: 0; border-top: 1px solid var(--hs-text); background: none; }
.hs-atelier .hs-card-body { padding: 20px 0 0; }
.hs-atelier .hs-quotes blockquote { font-size: 1.75rem; }
.hs-atelier .hs-footer { background: var(--hs-text); color: var(--hs-bg); }
`,
};
