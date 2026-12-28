import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Gallery, GalleryPhoto } from '@/lib/gallery-types';
import { mockFetch, type Call } from '@/test/fetch-mock';
import { GalleryManager } from './gallery-manager';

const photo = (id: string, caption: GalleryPhoto['caption'], extra: Partial<GalleryPhoto> = {}): GalleryPhoto => ({
  id,
  categoryId: 'c1',
  unitTypeId: null,
  unitId: null,
  caption,
  isCover: false,
  position: 0,
  originalSha256: id.repeat(64).slice(0, 64),
  bytes: 1000,
  width: 1600,
  height: 1200,
  variants: [{ size: 480, sha256: `${id}480`.padEnd(64, '0'), bytes: 100 }],
  createdAt: '2026-12-09T08:00:00.000Z',
  ...extra,
});

const FACADE = photo('p1', { sr: 'Fasada', en: 'Facade' }, { isCover: true });
const DRAFT = photo('p2', {});
const POOL = photo('p3', { sr: 'Bazen' });
const GALLERY: Gallery = {
  categories: [{ id: 'c1', name: { sr: 'Sobe', en: 'Rooms' }, position: 1 }],
  photos: [FACADE, DRAFT, POOL],
  usedBytes: 3 * 1024 * 1024,
};

function setup(role: string, state = 'VALID', after: Gallery = GALLERY, subscriptionStatus?: string) {
  let n = 0;
  return mockFetch({
    'GET /api/licence': { body: { activated: true, modules: ['hotel.website'], limits: {}, state, subscriptionStatus } },
    'GET /api/auth/me': { body: { role } },
    'GET /api/gallery': () => ({ body: n++ === 0 ? GALLERY : after }),
    'GET /api/unit-types': { body: [{ id: 't1', code: 'DBL', name: { sr: 'Dvokrevetna' }, capacity: 2, beds: null, description: null, active: true }] },
    'PUT /api/gallery/order': { body: after },
    'PUT /api/gallery/photos/p2': { body: { ...DRAFT, caption: { sr: 'Terasa' } } },
  });
}

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('GalleryManager', () => {
  it('a photo without a Serbian caption is marked "Nedostaje opis"; the cover is marked "Naslovna"', async () => {
    setup('manager');
    render(<GalleryManager />);
    const draft = await screen.findByTestId('photo-p2');
    expect(within(draft).getByText('Nedostaje opis')).toBeInTheDocument();
    expect(within(draft).getByRole('img')).toHaveAttribute('alt', 'Fotografija bez opisa');
    for (const id of ['photo-p1', 'photo-p3']) expect(within(screen.getByTestId(id)).queryByText('Nedostaje opis')).toBeNull();
    expect(within(screen.getByTestId('photo-p1')).getByText('Naslovna')).toBeInTheDocument();
    expect(within(screen.getByTestId('photo-p1')).getByRole('img')).toHaveAttribute('src', `/api/media/${FACADE.variants[0].sha256}`);
    expect(screen.getByText('Zauzeto: 3,0 MB')).toBeInTheDocument();
  });

  it('dragging a photo onto another moves it there and saves the whole order', async () => {
    const calls = setup('owner', 'VALID', { ...GALLERY, photos: [POOL, FACADE, DRAFT] });
    render(<GalleryManager />);
    const pool = await screen.findByTestId('photo-p3');
    await waitFor(() => expect(pool).toHaveAttribute('draggable', 'true'));
    fireEvent.dragStart(pool);
    fireEvent.dragOver(screen.getByTestId('photo-p1'));
    fireEvent.drop(screen.getByTestId('photo-p1'));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toEqual({ method: 'PUT', url: '/api/gallery/order', body: { photoIds: ['p3', 'p1', 'p2'] } });
    expect(await screen.findByRole('status')).toHaveTextContent('Redosled je sačuvan.');
    const order = within(screen.getByRole('list', { name: 'Fotografije' })).getAllByRole('listitem').map((li) => li.dataset.testid);
    expect(order).toEqual(['photo-p3', 'photo-p1', 'photo-p2']);
  });

  it('from the keyboard, "Dole" moves a photo one place down; the first has no "Gore"', async () => {
    const calls = setup('manager');
    render(<GalleryManager />);
    await userEvent.click(await screen.findByRole('button', { name: 'Dole: Fasada' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({ photoIds: ['p2', 'p1', 'p3'] });
    expect(screen.getByRole('button', { name: 'Gore: Fasada' })).toBeDisabled();
  });

  it('editing a draft sends caption, category, unit type and cover', async () => {
    const calls = setup('manager');
    render(<GalleryManager />);
    await userEvent.click(await screen.findByRole('button', { name: 'Uredi: fotografija 2' }));
    const form = screen.getByTestId('photo-p2');
    await userEvent.type(within(form).getByLabelText('Opis na srpskom'), 'Terasa');
    await userEvent.selectOptions(within(form).getByLabelText('Tip smeštaja'), 't1');
    await userEvent.click(within(form).getByRole('button', { name: 'Sačuvaj' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toEqual({
      method: 'PUT',
      url: '/api/gallery/photos/p2',
      body: { caption: { sr: 'Terasa', en: '' }, categoryId: 'c1', unitTypeId: 't1', unitId: null, isCover: false },
    });
  });

  it('a receptionist sees the photos and their marks, without upload, order or edit controls', async () => {
    const calls = setup('receptionist');
    render(<GalleryManager />);
    const draft = await screen.findByTestId('photo-p2');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Uredi/ })).toBeNull());
    expect(within(draft).getByText('Nedostaje opis')).toBeInTheDocument();
    expect(screen.queryByLabelText('Dodaj fotografije')).toBeNull();
    expect(draft).toHaveAttribute('draggable', 'false');
    expect(writes(calls)).toEqual([]);
  });

  it('in safe mode the controls are off', async () => {
    setup('owner', 'EXPIRED');
    render(<GalleryManager />);
    await screen.findByTestId('photo-p2');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dole: Fasada' })).toBeDisabled());
    expect(screen.getByLabelText('Dodaj fotografije')).toBeDisabled();
  });

  // A revoked installation is still VALID (mode full), but the guard answers licence_revoked to gallery changes. The
  // reason is the licence banner of the app shell (REVOKED_TEXT); the gallery has no hint of its own, as in safe mode.
  // Mutation: useReadOnly from the mode alone (mode !== 'full'): the controls stay enabled.
  it('revoked but still VALID: the controls are off', async () => {
    setup('owner', 'VALID', GALLERY, 'revoked');
    render(<GalleryManager />);
    await screen.findByTestId('photo-p2');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dole: Fasada' })).toBeDisabled());
    expect(screen.getByLabelText('Dodaj fotografije')).toBeDisabled();
  });
});
