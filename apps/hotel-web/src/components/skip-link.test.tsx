import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '@/test/fetch-mock';
import { AppShell } from './app-shell';
import { SkipLink } from './skip-link';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SkipLink', () => {
  it('moves focus to <main> and adds no tab stop of its own', async () => {
    const user = userEvent.setup();
    render(
      <>
        <SkipLink />
        <nav>
          <a href="/a">A</a>
        </nav>
        <main>
          <h1>Kalendar</h1>
        </main>
      </>,
    );
    await user.click(screen.getByRole('link', { name: 'Preskoči na sadržaj' }));
    // Mutation check: delete the focus() call in skip-link.tsx and this fails.
    expect(screen.getByRole('main')).toHaveFocus();
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1');
  });

  it('without a <main> yet (loading) it leaves the click alone', () => {
    render(<SkipLink />);
    const link = screen.getByRole('link', { name: 'Preskoči na sadržaj' });
    // Mutation check: move preventDefault above the <main> lookup and this fails.
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it('AppShell puts it before the menu: the first Tab stop of every signed-in screen', async () => {
    const calls = mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core'], limits: {}, state: 'VALID' } },
    });
    const user = userEvent.setup();
    render(
      <AppShell>
        <main>
          <h1>Jedinice</h1>
        </main>
      </AppShell>,
    );
    await user.tab();
    // Mutation check: remove <SkipLink /> from app-shell.tsx and the first stop is "Kalendar".
    expect(screen.getByRole('link', { name: 'Preskoči na sadržaj' })).toHaveFocus();
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
  });

  it('is off-screen until focused, then visible with a focus ring', () => {
    const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8');
    expect(css).toMatch(/\.skip-link\s*\{[^}]*top:\s*-64px/);
    expect(css).toMatch(/\.skip-link:focus-visible\s*\{[^}]*top:\s*8px[^}]*outline:\s*3px solid/);
  });
});
