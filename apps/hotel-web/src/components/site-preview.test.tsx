import type { SitePackage } from '@hotel/hub-protocol';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { SitePreview } from './site-preview';

const PKG: SitePackage = {
  theme: 'atelier',
  brand: { colors: { primary: '#1f2933', accent: '#b08d57' }, fonts: { heading: 'Georgia', body: 'Inter' } },
  languages: ['sr', 'en'],
  defaultLanguage: 'sr',
  pages: [
    { slug: '', title: { sr: 'Početna', en: 'Home' }, blocks: [{ id: 'h', hidden: false, kind: 'hero', title: { sr: 'Dobro došli', en: 'Welcome' } }] },
    { slug: 'sobe', title: { sr: 'Sobe', en: 'Rooms' }, blocks: [] },
  ],
  property: { name: 'Hotel Probni', address: 'Glavna 1', city: 'Novi Sad' },
  rooms: [],
  photos: {},
};

function at(query: string) {
  window.history.pushState({}, '', `/sajt/pregled${query}`);
}

afterEach(() => {
  vi.unstubAllGlobals();
  at('');
});

describe('SitePreview', () => {
  it('renders the saved package with its theme in the language of the query, links staying inside the preview', async () => {
    at('?lang=en&path=');
    const calls = mockFetch({ 'GET /api/site/preview-package': { body: PKG } });
    const { container } = render(<SitePreview />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome' })).toBeInTheDocument();
    expect(calls[0].url).toBe('/api/site/preview-package?lang=en');
    expect(screen.queryByText('Dobro došli')).toBeNull();
    expect(container.querySelector('.hs.hs-atelier')).not.toBeNull();
    // The theme writes ?lang=&path= links; the width is never part of them.
    expect(screen.getByRole('link', { name: 'Rooms' })).toHaveAttribute('href', '?lang=en&path=sobe');
    expect(container.querySelector('.hotel-btt')).toHaveAttribute('aria-label', 'Back to top');
  });

  it('in Serbian the Back to top button says "Nazad na vrh"', async () => {
    at('?lang=sr&path=sobe');
    mockFetch({ 'GET /api/site/preview-package': { body: PKG } });
    const { container } = render(<SitePreview />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sobe' })).toBeInTheDocument();
    expect(container.querySelector('.hotel-btt')).toHaveAttribute('aria-label', 'Nazad na vrh');
  });

  it('a page the site does not have is a message, not an empty frame', async () => {
    at('?lang=sr&path=nema');
    mockFetch({ 'GET /api/site/preview-package': { body: PKG } });
    render(<SitePreview />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ova stranica ili jezik ne postoje na sajtu.');
  });

  it('a language the licence cut is the API refusal, shown as a message', async () => {
    at('?lang=en');
    mockFetch({ 'GET /api/site/preview-package': apiError(422, 'validation_failed', 'x', { field: 'lang' }) });
    render(<SitePreview />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });
});
