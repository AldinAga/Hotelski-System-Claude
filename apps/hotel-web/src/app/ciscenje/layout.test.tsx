import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { portalViewport } from '@/components/portal-viewport';
import { mockFetch } from '@/test/fetch-mock';
import CleanerLayout, { metadata, viewport } from './[token]/layout';
import BoardLayout from './(tabla)/layout';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('/ciscenje layouts', () => {
  it('the staff board has the menu and the app back-to-top button (AppShell)', async () => {
    const calls = mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.housekeeping'], limits: {}, state: 'VALID' } },
    });
    render(
      <BoardLayout>
        <main>
          <h1>Čišćenje</h1>
        </main>
      </BoardLayout>,
    );
    expect(screen.getByRole('navigation', { name: 'Glavni meni' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toHaveClass('back-to-top--app');
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
  });

  it('the cleaner page has no menu, no licence call and no session: only the page itself', () => {
    const calls = mockFetch({});
    render(
      <CleanerLayout>
        <main>
          <h1>Čišćenje</h1>
        </main>
      </CleanerLayout>,
    );
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('the cleaner page is not indexed, sends no referrer and uses the edge-to-edge portal viewport', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.referrer).toBe('no-referrer');
    expect(viewport).toBe(portalViewport);
  });
});
