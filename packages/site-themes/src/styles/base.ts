// Shared layout of the three themes. Rendered as a <style href precedence>
// (the package's pattern, see back-to-top.tsx) so the hub and the editor's
// preview need no CSS loader. Colours come from the brand as custom properties
// set on .hs by renderSite. Motion: only opacity and transform, and none at all
// under prefers-reduced-motion. No webfonts: nothing is loaded from outside.
/** The page background of every theme: light in both colour schemes (color-scheme: light). */
export const HS_BG = '#fbfaf7';

export const BASE_CSS = `
.hs {
  --hs-bg: ${HS_BG};
  --hs-surface: #ffffff;
  --hs-text: #1c1d1f;
  --hs-muted: #5b5f66;
  --hs-line: rgba(28, 29, 31, 0.12);
  --hs-radius: 4px;
  --hs-max: 1180px;
  --hs-gap: clamp(20px, 4vw, 40px);
  --hs-space: clamp(64px, 10vw, 128px);
  --btt-bg: var(--hs-primary);
  --btt-fg: var(--hs-on-primary);
  --btt-ring: var(--hs-ring);
  /* The page stays light in a dark scheme, so the button keeps the brand and a ring that shows on --hs-bg. */
  --btt-bg-dark: var(--hs-primary);
  --btt-fg-dark: var(--hs-on-primary);
  --btt-ring-dark: var(--hs-ring);
  color-scheme: light;
  min-height: 100vh;
  background: var(--hs-bg);
  color: var(--hs-text);
  font-family: var(--hs-font-body);
  font-size: 1.0625rem;
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
.hs *, .hs *::before, .hs *::after { box-sizing: border-box; }
.hs h1, .hs h2, .hs h3 {
  font-family: var(--hs-font-heading);
  font-weight: 500;
  line-height: 1.12;
  letter-spacing: -0.01em;
  margin: 0 0 0.5em;
  text-wrap: balance;
}
.hs p { margin: 0 0 1em; text-wrap: pretty; }
.hs img { display: block; max-width: 100%; height: auto; }
.hs picture { display: block; overflow: hidden; }
.hs ul { list-style: none; margin: 0; padding: 0; }
.hs a { color: inherit; }
.hs a:focus-visible, .hs button:focus-visible, .hs summary:focus-visible {
  outline: 3px solid var(--hs-ring);
  outline-offset: 3px;
  border-radius: 2px;
}
.hs-skip {
  position: absolute;
  left: 16px;
  top: 12px;
  z-index: 60;
  padding: 10px 16px;
  background: var(--hs-primary);
  color: var(--hs-on-primary);
  transform: translateY(-200%);
}
.hs-skip:focus { transform: none; }
.hs-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.hs-inner { width: min(100% - 2 * var(--hs-gap), var(--hs-max)); margin-inline: auto; }
.hs-block { padding-block: var(--hs-space); }
.hs-block + .hs-block:not(.hs-hero) { padding-top: 0; }
.hs-narrow .hs-inner { max-width: 720px; }
.hs-title { font-size: clamp(2rem, 4.2vw, 3.25rem); }
.hs-prose { max-width: 64ch; color: var(--hs-muted); }
.hs-meta { color: var(--hs-muted); font-size: 0.9375rem; margin-bottom: 0.5em; }

.hs-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  padding: 12px 28px;
  border: 0;
  border-radius: var(--hs-radius);
  background: var(--hs-primary);
  color: var(--hs-on-primary);
  font: inherit;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-decoration: none;
  cursor: pointer;
  transition: transform 180ms ease-out, opacity 180ms ease-out;
}
.hs-button:hover { transform: translateY(-2px); }
.hs-button:active { transform: none; opacity: 0.9; }
.hs-button-accent { background: var(--hs-accent); color: var(--hs-on-accent); }
.hs-link { font-weight: 600; text-underline-offset: 4px; }

.hs-header { position: relative; z-index: 10; border-bottom: 1px solid var(--hs-line); background: var(--hs-surface); }
.hs-header-row { display: flex; align-items: center; gap: 24px; min-height: 76px; }
.hs-brand { display: flex; align-items: center; gap: 12px; text-decoration: none; font-family: var(--hs-font-heading); font-size: 1.375rem; }
.hs-brand picture { width: auto; max-width: 160px; }
.hs-brand img { max-height: 48px; width: auto; }
.hs-nav { margin-left: auto; }
.hs-nav ul { display: flex; gap: 4px; overflow-x: auto; }
.hs-nav a { display: block; padding: 10px 12px; text-decoration: none; white-space: nowrap; }
.hs-nav a[aria-current="page"] { text-decoration: underline; text-underline-offset: 6px; text-decoration-thickness: 2px; }
.hs-langs { display: flex; gap: 2px; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.08em; }
.hs-langs a { padding: 10px 6px; text-decoration: none; opacity: 0.6; }
.hs-langs a[aria-current="true"] { opacity: 1; font-weight: 700; }
.hs-header .hs-button { min-height: 44px; padding: 10px 20px; }

.hs-page-title { padding-block: clamp(56px, 8vw, 96px) 0; }
.hs-page-title h1 { font-size: clamp(2.5rem, 6vw, 4.5rem); }

.hs-hero { position: relative; padding: 0; overflow: hidden; }
.hs-hero-text { position: relative; animation: hs-rise 700ms ease-out both; }
.hs-hero-title { font-size: clamp(2.75rem, 7vw, 5.75rem); margin-bottom: 0.3em; }
.hs-hero-sub { font-size: clamp(1.125rem, 1.8vw, 1.375rem); max-width: 40ch; }
.hs-hero picture img { width: 100%; height: 100%; object-fit: cover; }
@keyframes hs-rise {
  from { opacity: 0; transform: translateY(16px); }
  to { opacity: 1; transform: none; }
}

.hs-feature .hs-inner { display: grid; gap: var(--hs-gap); align-items: center; }
@media (min-width: 900px) {
  .hs-feature .hs-inner { grid-template-columns: 1fr 1fr; }
  .hs-restaurant.hs-feature .hs-feature-text { order: 2; }
}
.hs-figure { margin: 0; }
.hs-figure figcaption { margin-top: 10px; font-size: 0.875rem; color: var(--hs-muted); }

.hs-cards { display: grid; gap: var(--hs-gap); grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); margin-top: 32px; }
.hs-card { display: flex; flex-direction: column; background: var(--hs-surface); border: 1px solid var(--hs-line); border-radius: var(--hs-radius); overflow: hidden; }
.hs-card picture img { aspect-ratio: 4 / 3; object-fit: cover; width: 100%; transition: transform 600ms ease-out; }
.hs-card:hover picture img { transform: scale(1.04); }
.hs-card-body { padding: 24px; display: flex; flex-direction: column; flex: 1; }
.hs-card-body h3 { font-size: 1.5rem; }
.hs-card-body .hs-link { margin-top: auto; }

.hs-gallery-grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr)); margin-top: 32px; }
.hs-gallery-grid img { aspect-ratio: 3 / 2; object-fit: cover; width: 100%; transition: transform 600ms ease-out; }
.hs-gallery-grid picture:hover img { transform: scale(1.03); }

.hs-quotes { display: grid; gap: var(--hs-gap); grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); margin-top: 32px; }
.hs-quotes figure { margin: 0; }
.hs-quotes blockquote { margin: 0 0 12px; font-family: var(--hs-font-heading); font-size: 1.5rem; line-height: 1.35; }
.hs-quotes figcaption { color: var(--hs-muted); font-size: 0.9375rem; }
.hs-quotes figcaption::before { content: "— "; }

.hs-split .hs-inner { display: grid; gap: var(--hs-gap); }
@media (min-width: 900px) { .hs-split .hs-inner { grid-template-columns: 3fr 2fr; align-items: start; } }
.hs-contact { display: flex; flex-direction: column; gap: 6px; font-style: normal; padding: 28px; background: var(--hs-surface); border: 1px solid var(--hs-line); border-radius: var(--hs-radius); }
.hs-contact span:first-child { font-family: var(--hs-font-heading); font-size: 1.375rem; }
.hs-contact a { text-underline-offset: 4px; }

.hs-faq-list { max-width: 820px; margin-top: 24px; border-top: 1px solid var(--hs-line); }
.hs-faq-list details { border-bottom: 1px solid var(--hs-line); }
.hs-faq-list summary { cursor: pointer; padding: 20px 0; font-weight: 600; font-size: 1.125rem; }
.hs-faq-list .hs-prose { padding-bottom: 12px; }

.hs-video { position: relative; aspect-ratio: 16 / 9; background: var(--hs-primary); color: var(--hs-on-primary); }
.hs-video iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
.hs-video-consent { display: grid; place-content: center; gap: 16px; padding: 24px; text-align: center; }
.hs-video-consent p { max-width: 48ch; margin: 0 auto; }

.hs-footer { margin-top: var(--hs-space); padding-block: 56px; background: var(--hs-primary); color: var(--hs-on-primary); }
/* Both sit on --hs-primary, so the ring (chosen against --hs-bg) must follow the text colour there. */
.hs-footer, .hs-video { --hs-ring: var(--hs-on-primary); }
.hs-footer .hs-inner { display: grid; gap: 32px; }
@media (min-width: 900px) { .hs-footer .hs-inner { grid-template-columns: 2fr 1fr; } }
.hs-footer .hs-contact { padding: 0; background: none; border: 0; }
.hs-footer nav ul { display: flex; flex-direction: column; gap: 4px; }
.hs-footer nav a { text-decoration: none; opacity: 0.85; }
.hs-footer nav a:hover { opacity: 1; }

.hs-booking-bar { display: none; }
@media (max-width: 767px) {
  .hs-header-row { flex-wrap: wrap; gap: 8px 16px; padding-block: 12px; }
  .hs-nav { order: 3; width: 100%; margin-left: 0; }
  .hs-header .hs-button { display: none; }
  .hs { padding-bottom: calc(76px + env(safe-area-inset-bottom)); }
  .hs-booking-bar {
    display: block;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    padding: 12px max(16px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    background: var(--hs-surface);
    border-top: 1px solid var(--hs-line);
    box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.08);
  }
  .hs-booking-bar .hs-button { width: 100%; }
  .hs .hotel-btt { bottom: calc(84px + env(safe-area-inset-bottom)); }
}

@media (prefers-reduced-motion: reduce) {
  .hs *, .hs *::before, .hs *::after { animation: none !important; transition: none !important; }
  .hs-button:hover, .hs-card:hover picture img, .hs-gallery-grid picture:hover img { transform: none; }
}
`;
