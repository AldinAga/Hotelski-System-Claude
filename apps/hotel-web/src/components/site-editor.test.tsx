import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Gallery } from '@/lib/gallery-types';
import type { SiteView } from '@/lib/site-types';
import { apiError, mockFetch, type Call, type Reply } from '@/test/fetch-mock';
import { SiteEditor } from './site-editor';

const HERO = { id: 'b-hero', hidden: false, kind: 'hero' as const, title: { sr: 'Dobro došli' } };
const STORY = { id: 'b-story', hidden: false, kind: 'story' as const, title: { sr: 'Naša priča', en: 'Our story' }, text: { sr: 'Od 1998.', en: 'Since 1998.' } };

const SITE: SiteView = {
  version: 3,
  theme: 'grand',
  colors: { primary: '#1f2933', accent: '#b08d57' },
  fonts: { heading: 'Georgia', body: 'Inter' },
  logoPhotoId: null,
  languages: ['sr', 'en'],
  domain: null,
  pages: [{ id: 'pg1', slug: '', title: { sr: 'Početna', en: 'Home' }, position: 1, isHome: true, blocks: [HERO, STORY] }],
};

const photo = (id: string, caption: { sr?: string }) => ({
  id,
  categoryId: 'c1',
  unitTypeId: null,
  unitId: null,
  caption,
  isCover: false,
  position: 0,
  originalSha256: '0'.repeat(64),
  bytes: 1,
  width: 1600,
  height: 1200,
  variants: [],
  createdAt: '2026-12-09T08:00:00.000Z',
});
const GALLERY: Gallery = { categories: [], photos: [photo('p1', { sr: 'Fasada' }), photo('p2', {})], usedBytes: 0 };

function setup(routes: Record<string, Reply | ((c: Call) => Reply)> = {}, site: SiteView = SITE, role = 'manager') {
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.website'], limits: {}, state: 'VALID' } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/site': { body: site },
    'GET /api/gallery': { body: GALLERY },
    ...routes,
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SiteEditor', () => {
  it('add, hide and move a block, then save: the whole list goes out with the version it was based on', async () => {
    const calls = setup({ 'PUT /api/site/pages/pg1/blocks': { body: { ...SITE, version: 4 } } });
    render(<SiteEditor />);
    await userEvent.selectOptions(await screen.findByLabelText('Vrsta bloka'), 'faq');
    await userEvent.click(screen.getByRole('button', { name: 'Dodaj blok' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sakrij: Naslovni deo: Dobro došli' }));
    await userEvent.click(screen.getByRole('button', { name: 'Dole: Naslovni deo: Dobro došli' }));
    expect(writes(calls)).toEqual([]); // nothing leaves before "Sačuvaj"
    await userEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    const put = writes(calls)[0];
    expect(put.url).toBe('/api/site/pages/pg1/blocks');
    expect(put.body).toEqual({
      version: 3,
      blocks: [STORY, { ...HERO, hidden: true }, { id: expect.stringMatching(/^[0-9a-f-]{36}$/), hidden: false, kind: 'faq', title: {}, items: [] }],
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Izmene su sačuvane.');
  });

  it('empty texts are left out of the saved block, since the site protocol refuses them', async () => {
    const calls = setup({ 'PUT /api/site/pages/pg1/blocks': { body: { ...SITE, version: 4 } } });
    render(<SiteEditor />);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Uredi' }))[0]);
    await userEvent.type(screen.getByLabelText(/^Podnaslov/), 'x');
    await userEvent.clear(screen.getByLabelText(/^Podnaslov/));
    await userEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect((writes(calls)[0].body as { blocks: unknown[] }).blocks[0]).toEqual({ ...HERO, subtitle: {} });
  });

  it('409: "Neko je u međuvremenu izmenio stranicu" and a refresh that reads the site again and drops the local changes', async () => {
    const calls = setup({ 'PUT /api/site/pages/pg1/blocks': apiError(409, 'version_conflict', 'x', { version: 5 }) });
    render(<SiteEditor />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sakrij: Naslovni deo: Dobro došli' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Neko je u međuvremenu izmenio stranicu');
    const gets = () => calls.filter((c) => c.method === 'GET' && c.url === '/api/site').length;
    expect(gets()).toBe(1);
    await userEvent.click(within(alert).getByRole('button', { name: 'Osveži prikaz' }));
    await waitFor(() => expect(gets()).toBe(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByRole('button', { name: 'Sakrij: Naslovni deo: Dobro došli' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sačuvaj izmene' })).toBeDisabled();
  });

  it('the language switch warns about the texts not translated to English', async () => {
    setup();
    render(<SiteEditor />);
    const blocks = await screen.findByRole('list', { name: 'Blokovi' });
    await userEvent.click(within(blocks).getAllByRole('button', { name: 'Uredi' })[0]);
    expect(screen.queryByRole('note')).toBeNull(); // in Serbian nothing is missing
    expect(within(blocks).queryByText('Nije prevedeno')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Engleski' }));
    expect(screen.getByRole('note')).toHaveTextContent('Nije prevedeno na engleski: Naslov.');
    expect(screen.getByRole('note')).toHaveTextContent('prikazuje srpski tekst');
    const [hero, story] = within(blocks).getAllByRole('listitem');
    expect(within(hero).getByText('Nije prevedeno')).toBeInTheDocument();
    expect(within(story).queryByText('Nije prevedeno')).toBeNull(); // translated
  });

  it('choosing a theme saves the whole settings and reloads the preview; blocks then save from the new version', async () => {
    const calls = setup({
      'PUT /api/site/settings': { body: { ...SITE, theme: 'atelier', version: 4 } },
      'PUT /api/site/pages/pg1/blocks': { body: { ...SITE, version: 5 } },
    });
    render(<SiteEditor />);
    const before = await screen.findByTitle('Pregled sajta');
    await userEvent.click(screen.getByRole('radio', { name: /Atelier/ }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toEqual({
      method: 'PUT',
      url: '/api/site/settings',
      body: { theme: 'atelier', colors: SITE.colors, fonts: SITE.fonts, logoPhotoId: null, languages: ['sr', 'en'], domain: null },
    });
    await waitFor(() => expect(before.isConnected).toBe(false));
    expect(screen.getByTitle('Pregled sajta')).not.toBe(before);
    expect(screen.getByRole('radio', { name: /Atelier/ })).toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: 'Sakrij: Naslovni deo: Dobro došli' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect((writes(calls)[1].body as { version: number }).version).toBe(4);
  });

  it('a logo without a Serbian caption is flagged as not going to the site; a captioned one is not', async () => {
    setup({}, { ...SITE, logoPhotoId: 'p2' });
    const { unmount } = render(<SiteEditor />);
    expect(await screen.findByText(/Logo nema opis na srpskom/)).toBeInTheDocument();
    unmount();
    setup({}, { ...SITE, logoPhotoId: 'p1' });
    render(<SiteEditor />);
    await waitFor(() => expect(screen.getByLabelText('Logo')).toHaveValue('p1'));
    expect(screen.queryByText(/Logo nema opis na srpskom/)).toBeNull();
  });

  it('a receptionist sees the blocks and the preview without change controls', async () => {
    const calls = setup({}, SITE, 'receptionist');
    render(<SiteEditor />);
    await screen.findByTitle('Pregled sajta');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sačuvaj izmene' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Dodaj blok' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sakrij: Naslovni deo: Dobro došli' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Atelier/ })).toBeDisabled();
    expect(writes(calls)).toEqual([]);
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to site.edit. The reason is
  // the licence banner of the app shell (REVOKED_TEXT); the editor has no hint of its own, as in safe mode.
  // Mutation: useReadOnly from the mode alone (mode !== 'full'): the block and theme controls stay enabled.
  it('revoked but still VALID: a manager gets the controls disabled', async () => {
    const calls = setup({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.website'], limits: {}, state: 'VALID', subscriptionStatus: 'revoked' } },
    });
    render(<SiteEditor />);
    await screen.findByTitle('Pregled sajta');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sakrij: Naslovni deo: Dobro došli' })).toBeDisabled());
    expect(screen.getByRole('radio', { name: /Atelier/ })).toBeDisabled();
    expect(writes(calls)).toEqual([]);
  });
});
