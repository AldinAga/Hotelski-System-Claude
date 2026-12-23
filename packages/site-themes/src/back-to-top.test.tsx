import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACK_TO_TOP_CSS, BackToTop } from './back-to-top';

function setScroll(y: number) {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
  act(() => {
    window.dispatchEvent(new Event('scroll'));
  });
}

function mockReducedMotion(reduce: boolean) {
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: reduce && q.includes('prefers-reduced-motion'),
    media: q,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('BackToTop (public hub pages)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    setScroll(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the label follows the page language (sr, en, de); any other language gets English', () => {
    // Mutation check: drop `de` from LABELS in back-to-top.tsx and the German case fails.
    for (const [lang, label] of [
      ['sr', 'Nazad na vrh'],
      ['en', 'Back to top'],
      ['de', 'Zurück nach oben'],
      ['fr', 'Back to top'],
    ]) {
      const { unmount } = render(<BackToTop lang={lang} />);
      const button = screen.getByLabelText(label, { selector: 'button' });
      expect(button).toHaveAttribute('title', label);
      unmount();
    }
  });

  it('stays hidden and out of the tab order until the page scrolls past the first screen', () => {
    render(<BackToTop lang="en" />);
    const button = screen.getByLabelText('Back to top', { selector: 'button' });
    expect(button).toHaveAttribute('tabindex', '-1');
    expect(button).toHaveAttribute('aria-hidden', 'true');
    setScroll(800);
    expect(button).not.toHaveClass('is-visible');
    setScroll(801);
    expect(button).toHaveAttribute('tabindex', '0');
    expect(button).not.toHaveAttribute('aria-hidden');
    expect(button).toHaveClass('hotel-btt', 'is-visible');
  });

  it('scrolls smoothly and moves focus to the heading inside main', () => {
    mockReducedMotion(false);
    render(
      <>
        <h1>Logo</h1>
        <main>
          <h1>Sobe</h1>
          <BackToTop lang="sr" />
        </main>
      </>,
    );
    setScroll(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Nazad na vrh' }));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Sobe' }));
  });

  it('with prefers-reduced-motion it jumps without animation', () => {
    mockReducedMotion(true);
    render(<BackToTop lang="en" />);
    setScroll(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Back to top' }));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('its style: fixed bottom right inside the safe area, a visible focus ring, a dark scheme, no motion when reduced', () => {
    const css = BACK_TO_TOP_CSS;
    expect(css).toMatch(/position:\s*fixed/);
    expect(css).toMatch(/right:\s*max\(16px, env\(safe-area-inset-right\)\)/);
    expect(css).toMatch(/bottom:\s*max\(16px, env\(safe-area-inset-bottom\)\)/);
    expect(css).toMatch(/\.hotel-btt:focus-visible\s*\{[^}]*outline:\s*3px solid/);
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\)\s*\{\s*\.hotel-btt\s*\{[^}]*background:/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*transition:\s*none/);
  });
});
