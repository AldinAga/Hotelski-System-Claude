import type { HeroLayout } from '../context';

/**
 * Retreat: a country or spa hotel. Warm paper background, soft rounded
 * photos, the hero framed inside the page with its text on a card.
 */
export const RETREAT: { hero: HeroLayout; css: string } = {
  hero: 'framed',
  css: `
.hs-retreat { --hs-bg: #f5f1ea; --hs-surface: #fffdf9; --hs-radius: 20px; --hs-line: rgba(60, 52, 40, 0.14); --hs-text: #2b2722; --hs-muted: #645c52; }
.hs-retreat .hs-header { background: var(--hs-bg); border-bottom: 0; }
.hs-retreat .hs-button { border-radius: 999px; }
.hs-retreat picture { border-radius: var(--hs-radius); }
.hs-retreat .hs-card { border: 0; box-shadow: 0 10px 30px rgba(60, 52, 40, 0.08); }
.hs-retreat .hs-card picture { border-radius: 0; }
.hs-retreat .hs-hero-framed { display: grid; width: min(100% - 2 * var(--hs-gap), 1400px); margin: clamp(12px, 2vw, 24px) auto 0; border-radius: calc(var(--hs-radius) * 1.5); min-height: min(80vh, 780px); background: var(--hs-primary); }
.hs-retreat .hs-hero-framed > * { grid-area: 1 / 1; }
.hs-retreat .hs-hero-framed .hs-hero-media { border-radius: 0; }
.hs-retreat .hs-hero-text {
  align-self: end;
  justify-self: start;
  margin: clamp(16px, 4vw, 48px);
  padding: clamp(24px, 4vw, 44px);
  max-width: 620px;
  background: var(--hs-surface);
  border-radius: var(--hs-radius);
}
.hs-retreat .hs-hero-title { font-size: clamp(2.5rem, 5.5vw, 4.5rem); }
.hs-retreat .hs-hero-sub { color: var(--hs-muted); }
.hs-retreat .hs-quotes li { padding: 32px; background: var(--hs-surface); border-radius: var(--hs-radius); }
.hs-retreat .hs-faq-list { border-top: 0; }
.hs-retreat .hs-faq-list details { margin-bottom: 12px; padding-inline: 24px; background: var(--hs-surface); border: 0; border-radius: 14px; }
.hs-retreat .hs-footer { border-radius: calc(var(--hs-radius) * 1.5) calc(var(--hs-radius) * 1.5) 0 0; }
`,
};
