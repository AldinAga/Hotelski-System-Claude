import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, mockFetch } from '@/test/fetch-mock';
import { PhotoUpload } from './photo-upload';

const jpeg = (name: string) => new File([new Uint8Array(16)], name, { type: 'image/jpeg' });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PhotoUpload', () => {
  it('shows which file is on its way, then the refusal in Serbian; the other file is uploaded', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let n = 0;
    const calls = mockFetch({
      'POST /api/gallery/photos': async () => {
        if (n++ > 0) return apiError(422, 'not_an_image');
        await held;
        return { status: 201, body: {} };
      },
    });
    const onUploaded = vi.fn();
    render(<PhotoUpload categoryId="c1" disabled={false} onUploaded={onUploaded} />);
    const input = screen.getByLabelText('Dodaj fotografije');
    await userEvent.upload(input, [jpeg('fasada.jpg'), jpeg('tekst.jpg')]);

    expect(await screen.findByRole('status')).toHaveTextContent('Otpremam 1 od 2: fasada.jpg');
    expect(screen.getByRole('progressbar', { name: 'Napredak otpremanja' })).toHaveAttribute('max', '2');
    expect(input).toBeDisabled();
    expect(onUploaded).not.toHaveBeenCalled();

    release();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('tekst.jpg: Datoteka nije slika u formatu JPEG, PNG ili WebP.');
    expect(alert).not.toHaveTextContent('fasada.jpg');
    expect(screen.queryByRole('status')).toBeNull();
    expect(input).toBeEnabled();
    expect(onUploaded).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /api/gallery/photos?categoryId=c1',
      'POST /api/gallery/photos?categoryId=c1',
    ]);
  });

  it('a file over 20 MB or of another type is not sent; a 413 from the API reads the same', async () => {
    const calls = mockFetch({
      // The API's parser answers 413 without a code of its own.
      'POST /api/gallery/photos': { status: 413, body: { statusCode: 413, message: 'request entity too large' } },
    });
    const big = jpeg('velika.jpg');
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    const gif = new File(['GIF89a'], 'anim.gif', { type: 'image/gif' });
    render(<PhotoUpload categoryId="c1" disabled={false} onUploaded={() => undefined} />);
    await userEvent.setup({ applyAccept: false }).upload(screen.getByLabelText('Dodaj fotografije'), [big, gif, jpeg('mala.jpg')]);

    const items = (await screen.findByRole('alert')).querySelectorAll('li');
    expect(Array.from(items, (li) => li.textContent)).toEqual([
      'velika.jpg: Slika je veća od 20 MB.',
      'anim.gif: Datoteka nije slika u formatu JPEG, PNG ili WebP.',
      'mala.jpg: Slika je veća od 20 MB.',
    ]);
    expect(calls).toHaveLength(1);
  });

  it('disabled (safe mode, a change in progress): no file can be chosen', () => {
    render(<PhotoUpload categoryId="c1" disabled onUploaded={() => undefined} />);
    expect(screen.getByLabelText('Dodaj fotografije')).toBeDisabled();
  });
});
