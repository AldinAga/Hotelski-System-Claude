// One stylesheet for every public page of the hub (themes, booking, payment,
// portal, "temporarily unavailable"). React 19 hoists a <style> with href and
// precedence into <head> once, however many buttons render. A theme recolours
// it through --btt-bg, --btt-fg and --btt-ring. Its own module (no React), so
// hotel-hub-web's middleware can put it into the plain-HTML unavailable page.
export const BACK_TO_TOP_CSS = `
.hotel-btt {
  position: fixed;
  right: max(16px, env(safe-area-inset-right));
  bottom: max(16px, env(safe-area-inset-bottom));
  z-index: 50;
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--btt-fg, #1f2933) 18%, transparent);
  border-radius: 50%;
  background: var(--btt-bg, #ffffff);
  color: var(--btt-fg, #1f2933);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.18);
  cursor: pointer;
  opacity: 0;
  visibility: hidden;
  transform: translateY(8px);
  transition: opacity 200ms ease-out, transform 200ms ease-out, visibility 0s linear 200ms;
}
.hotel-btt.is-visible {
  opacity: 1;
  visibility: visible;
  transform: none;
  transition: opacity 200ms ease-out, transform 200ms ease-out, visibility 0s;
}
.hotel-btt:hover { transform: translateY(-2px); }
.hotel-btt:focus-visible {
  outline: 3px solid var(--btt-ring, #2563eb);
  outline-offset: 3px;
}
.hotel-btt svg { width: 22px; height: 22px; }
@media (prefers-color-scheme: dark) {
  .hotel-btt {
    background: var(--btt-bg-dark, #111827);
    color: var(--btt-fg-dark, #f9fafb);
    border-color: rgba(249, 250, 251, 0.24);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.5);
  }
  .hotel-btt:focus-visible { outline-color: var(--btt-ring-dark, #93c5fd); }
}
@media (prefers-reduced-motion: reduce) {
  .hotel-btt, .hotel-btt.is-visible, .hotel-btt:hover { transition: none; transform: none; }
}
`;
