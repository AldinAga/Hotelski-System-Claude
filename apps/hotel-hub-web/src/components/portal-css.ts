// The guest portal's stylesheet. Mobile first: one column, nothing wider than
// the screen (checkin-form.test.tsx refuses a fixed width above 375 px), 16 px
// inputs so phones do not zoom, light and dark from the system setting.
export const PORTAL_CSS = `
.portal {
  --p-bg: #f7f5f2;
  --p-fg: #1f2933;
  --p-muted: #52606d;
  --p-card: #ffffff;
  --p-line: #d9d4cc;
  --p-accent: #1f4e5f;
  --p-accent-fg: #ffffff;
  --p-error: #a61b1b;
  box-sizing: border-box;
  min-height: 100vh;
  margin: 0;
  padding: 24px max(16px, env(safe-area-inset-right)) 96px max(16px, env(safe-area-inset-left));
  background: var(--p-bg);
  color: var(--p-fg);
  font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
@media (prefers-color-scheme: dark) {
  .portal {
    --p-bg: #14181c;
    --p-fg: #e9edf1;
    --p-muted: #aab4be;
    --p-card: #1d2328;
    --p-line: #36404a;
    --p-accent: #8cc7d9;
    --p-accent-fg: #0d1b21;
    --p-error: #ff9b9b;
  }
}
.portal *, .portal *::before, .portal *::after { box-sizing: border-box; }
.portal-inner { max-width: 40rem; margin: 0 auto; }
.portal h1 { font-size: 1.75rem; line-height: 1.25; margin: 8px 0 4px; }
.portal h2 { font-size: 1.2rem; margin: 32px 0 8px; }
.portal-stay { color: var(--p-muted); margin: 0 0 8px; }
.portal-text { white-space: pre-line; overflow-wrap: anywhere; margin: 0; }
.portal-form { margin-top: 32px; padding: 20px 16px; background: var(--p-card); border: 1px solid var(--p-line); border-radius: 12px; }
.portal-form fieldset { border: 1px solid var(--p-line); border-radius: 8px; margin: 0 0 16px; padding: 12px; min-width: 0; }
.portal-form legend { font-weight: 600; padding: 0 4px; }
.portal-field { display: block; margin: 0 0 12px; }
.portal-field > span { display: block; margin-bottom: 4px; }
.portal-form input[type="text"], .portal-form input[type="date"], .portal-form input[type="time"] {
  display: block;
  width: 100%;
  max-width: 100%;
  min-height: 44px;
  padding: 8px 10px;
  font: inherit;
  color: var(--p-fg);
  background: var(--p-bg);
  border: 1px solid var(--p-line);
  border-radius: 6px;
}
.portal-check { display: flex; gap: 10px; align-items: flex-start; margin: 16px 0; }
.portal-check input { width: 22px; height: 22px; margin-top: 2px; flex: none; }
.portal-actions { display: flex; flex-wrap: wrap; gap: 12px; }
.portal button {
  min-height: 44px;
  padding: 10px 18px;
  font: inherit;
  border-radius: 8px;
  border: 1px solid var(--p-accent);
  background: transparent;
  color: var(--p-fg);
  cursor: pointer;
}
.portal button[type="submit"] { background: var(--p-accent); color: var(--p-accent-fg); font-weight: 600; }
.portal button:disabled { opacity: 0.6; cursor: default; }
.portal input:focus-visible, .portal button:focus-visible { outline: 3px solid var(--p-accent); outline-offset: 2px; }
.portal-error { color: var(--p-error); font-weight: 600; }
.portal-done { padding: 16px; border-left: 4px solid var(--p-accent); background: var(--p-card); }
`;
