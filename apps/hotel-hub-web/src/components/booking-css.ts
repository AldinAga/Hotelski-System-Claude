// The booking page's stylesheet. Mobile first: one column at 375 px, two from
// 640 px; 16 px inputs so phones do not zoom; light and dark from the system
// setting. The hotel's brand colour (its published site, Task 9) comes in as
// --bk-brand / --bk-brand-fg on .bk and is the accent of the light scheme only
// (the page sends it only with 3:1 contrast to the light background); the dark
// scheme sets its own accent, so contrast holds whatever colour the hotel
// chose. Button rules skip .hotel-btt: Back to top keeps its own style and
// focus ring (packages/site-themes/src/back-to-top-css.ts). In the widget
// (data-embed) the page has no minimum height: its height is reported to the
// page around the iframe.
export const BOOKING_CSS = `
.bk {
  --bk-bg: #f7f5f2;
  --bk-fg: #1c1d1f;
  --bk-muted: #52606d;
  --bk-card: #ffffff;
  --bk-line: #d9d4cc;
  --bk-error: #a61b1b;
  --bk-accent: var(--bk-brand, #1f4e5f);
  --bk-accent-fg: var(--bk-brand-fg, #ffffff);
  box-sizing: border-box;
  min-height: 100vh;
  margin: 0;
  padding: 0 max(16px, env(safe-area-inset-right)) 96px max(16px, env(safe-area-inset-left));
  background: var(--bk-bg);
  color: var(--bk-fg);
  font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.bk[data-embed] { min-height: 0; padding-bottom: 24px; background: transparent; }
@media (prefers-color-scheme: dark) {
  .bk {
    --bk-bg: #14181c;
    --bk-fg: #e9edf1;
    --bk-muted: #aab4be;
    --bk-card: #1d2328;
    --bk-line: #36404a;
    --bk-error: #ff9b9b;
    --bk-accent: #8cc7d9;
    --bk-accent-fg: #0d1b21;
  }
}
.bk *, .bk *::before, .bk *::after { box-sizing: border-box; }
.bk-top { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; max-width: 56rem; margin: 0 auto; padding: 16px 0; border-bottom: 1px solid var(--bk-line); }
.bk-hotel { font-weight: 600; font-size: 1.05rem; }
.bk-top a { color: inherit; text-underline-offset: 3px; }
.bk-main { max-width: 56rem; margin: 0 auto; padding-top: 24px; }
.bk h1 { font-size: clamp(1.6rem, 5vw, 2.2rem); line-height: 1.2; margin: 0 0 8px; letter-spacing: -0.01em; text-wrap: balance; }
.bk h2 { font-size: 1.25rem; margin: 32px 0 12px; }
.bk h3 { font-size: 1.1rem; margin: 0 0 2px; }
.bk-lead { color: var(--bk-muted); margin: 0 0 24px; max-width: 40rem; }
.bk-search, .bk-form, .bk-card, .bk-done {
  background: var(--bk-card);
  border: 1px solid var(--bk-line);
  border-radius: 12px;
  padding: 16px;
}
.bk-search { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: end; }
.bk-search > .bk-primary, .bk-search > .bk-error { grid-column: 1 / -1; }
@media (min-width: 640px) { .bk-search { grid-template-columns: repeat(4, 1fr) auto; } .bk-search > .bk-primary { grid-column: auto; } }
.bk-field { display: block; margin: 0 0 12px; min-width: 0; }
.bk-search .bk-field { margin: 0; }
.bk-field > span { display: block; margin-bottom: 4px; font-size: 0.95rem; }
.bk input, .bk select, .bk textarea {
  display: block;
  width: 100%;
  max-width: 100%;
  min-height: 44px;
  padding: 8px 10px;
  font: inherit;
  color: var(--bk-fg);
  background: var(--bk-bg);
  border: 1px solid var(--bk-line);
  border-radius: 8px;
}
.bk-grid { display: grid; gap: 0 12px; }
@media (min-width: 640px) { .bk-grid { grid-template-columns: 1fr 1fr; } }
.bk-results ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.bk-card { display: grid; gap: 12px; }
@media (min-width: 640px) { .bk-card { grid-template-columns: 1fr auto; align-items: center; } .bk-offer { text-align: right; } }
.bk-price { font-weight: 600; margin: 0; }
.bk-muted { color: var(--bk-muted); margin: 0; }
.bk-small { font-size: 0.9rem; }
.bk-reason { margin: 0; color: var(--bk-muted); font-style: italic; }
.bk-offer .bk-primary { margin-top: 10px; }
.bk-empty { margin: 0; }
.bk-form { margin-top: 24px; }
.bk-form h2 { margin-top: 0; }
.bk-turnstile { margin: 12px 0; min-height: 65px; }
.bk-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; }
.bk button:not(.hotel-btt) {
  min-height: 44px;
  padding: 10px 18px;
  font: inherit;
  border-radius: 8px;
  border: 1px solid var(--bk-accent);
  background: transparent;
  color: var(--bk-fg);
  cursor: pointer;
}
.bk .bk-primary { background: var(--bk-accent); color: var(--bk-accent-fg); font-weight: 600; }
.bk button:not(.hotel-btt):disabled { opacity: 0.6; cursor: default; }
.bk a:focus-visible, .bk input:focus-visible, .bk select:focus-visible, .bk textarea:focus-visible, .bk button:not(.hotel-btt):focus-visible, .bk h2:focus-visible {
  outline: 3px solid var(--bk-accent);
  outline-offset: 2px;
}
.bk-error { color: var(--bk-error); font-weight: 600; margin: 12px 0 0; }
.bk-done { margin-top: 24px; border-left: 4px solid var(--bk-accent); }
.bk-done p { margin: 0; }
.bk-done-title { font-weight: 600; font-size: 1.1rem; margin-bottom: 4px !important; }
@media (prefers-reduced-motion: no-preference) {
  .bk-card, .bk-form, .bk-done { animation: bk-in 200ms ease-out; }
  @keyframes bk-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
}
`;
