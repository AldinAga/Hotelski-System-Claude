import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ApiError } from './api';
import { galleryMessage } from './gallery-messages';
import { messageFor } from './messages';

describe('galleryMessage', () => {
  it('has its own words for every refusal the gallery code in hotel-api throws', () => {
    const dir = resolve(__dirname, '../../../hotel-api/src/gallery');
    const codes = new Set<string>();
    // gallery.controller.ts is left out: its only refusal (media_not_found) answers an <img>, not the screen.
    for (const file of ['image-pipeline.ts', 'gallery.service.ts']) {
      const source = readFileSync(resolve(dir, file), 'utf8');
      for (const m of source.matchAll(/new DomainError\(\s*'([a-z_]+)'/g)) codes.add(m[1]);
    }
    expect([...codes]).toEqual(expect.arrayContaining(['image_too_large', 'image_too_small', 'not_an_image']));
    for (const code of codes) {
      const err = new ApiError(422, code, 'x', null);
      expect(galleryMessage(err), code).not.toBe(messageFor(err));
    }
  });
});
