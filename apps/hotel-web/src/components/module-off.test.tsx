import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BookingRequestsList } from './booking-requests-list';
import { CompaniesList } from './companies-list';
import { GalleryManager } from './gallery-manager';
import { HubLinkPanel } from './hub-link-panel';
import { PublishPanel } from './publish-panel';
import { SiteEditor } from './site-editor';
import { WidgetSettingsForm } from './widget-settings-form';

// The server is the judge of a module: GET /licence may still list it (a plan
// changed a moment ago, a stale snapshot) while every route of the module
// answers 403 module_not_licensed. Each add-on screen must then say so in
// Serbian instead of breaking or spinning. Housekeeping, maintenance and POS
// have the same check in their own specs.

const TEXT = 'Ovaj modul nije uključen u licencu.';

/** /licence lists every add-on and the user is a manager; every other call is the guard's 403. */
function serverRefusesModules(): string[] {
  const seen: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0];
      const method = (init?.method ?? 'GET').toUpperCase();
      seen.push(`${method} ${path}`);
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (path === '/api/licence') {
        return json(200, {
          activated: true,
          state: 'VALID',
          modules: ['hotel.core', 'hotel.folio', 'hotel.b2b', 'hotel.booking_engine', 'hotel.website', 'hotel.guest_portal', 'hotel.card_payments'],
          limits: {},
        });
      }
      if (path === '/api/auth/me') return json(200, { role: 'manager' });
      return json(403, { code: 'module_not_licensed', message: 'server text', details: { module: 'hotel.x', action: 'x.view' } });
    }),
  );
  return seen;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const SCREENS: Array<[string, () => ReactElement, string]> = [
  ['Firme', () => <CompaniesList />, 'GET /api/companies'],
  ['Galerija', () => <GalleryManager />, 'GET /api/gallery'],
  ['Sajt (uređivač)', () => <SiteEditor />, 'GET /api/site'],
  ['Sajt (objava)', () => <PublishPanel />, 'GET /api/site/versions'],
  ['Hub', () => <HubLinkPanel />, 'GET /api/hub/status'],
  ['Online rezervacije', () => <WidgetSettingsForm />, 'GET /api/settings/online'],
  ['Zahtevi', () => <BookingRequestsList />, 'GET /api/booking-requests'],
];

describe('an add-on screen whose module the server refuses', () => {
  it.each(SCREENS)('%s: shows the licence text, not a crash or an endless "Učitavanje…"', async (_name, screenOf, call) => {
    const seen = serverRefusesModules();
    render(screenOf());
    expect(await screen.findByText(TEXT)).toBeInTheDocument();
    // The refusal really came from the module's own route.
    expect(seen).toContain(call);
    expect(screen.queryByText('Učitavanje…')).not.toBeInTheDocument();
  });
});
