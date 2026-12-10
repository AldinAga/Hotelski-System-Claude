import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import request from 'supertest';
import { MediaStore } from '../src/gallery/media-store';
import { startFrontDesk, type FrontDesk } from './front-desk';

// The gallery (phase 3, Task 7): uploads through the raw-body exception of
// src/http.ts, WebP sizes on disk by hash, the storage limit, the cover.

const MEDIA = mkdtempSync(join(tmpdir(), 'hotel-media-'));
const PHOTO = readFileSync(join(__dirname, 'fixtures/photo-with-gps.jpg'));
const FRONT_DESK = '192.168.1.199:4201';
const WEBSITE = {
  modules: ['hotel.core', 'hotel.folio', 'hotel.website'],
  limits: { rooms: 20, users: 10, gallery_storage_gb: 1 },
};
const ZERO_UUID = '00000000-0000-4000-8000-000000000000';
const MB = 1024 * 1024;

// On the CI runner (run 48559769764) a setUp took up to 3.9 s and the role test 4.7 s; two runs went past jest's 5 s.
jest.setTimeout(20_000);

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const at = (hash: string) => join(hash.slice(0, 2), hash);

/** Every file under the media directory, relative and sorted. */
function files(dir = MEDIA): string[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [relative(MEDIA, path)];
    })
    .sort();
}

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 30, g: 90, b: 60 } } })
    .png()
    .toBuffer();

describe('gallery (e2e)', () => {
  let fd: FrontDesk;
  let categoryId: string;

  beforeAll(async () => {
    // MediaStore reads it when the app is built.
    process.env.HOTEL_MEDIA_DIR = MEDIA;
    fd = await startFrontDesk();
  });
  afterAll(async () => {
    await fd.close();
    rmSync(MEDIA, { recursive: true, force: true });
  });

  async function setUp(licence: Parameters<FrontDesk['reset']>[0] = WEBSITE): Promise<void> {
    await fd.reset(licence);
    for (const name of readdirSync(MEDIA)) rmSync(join(MEDIA, name), { recursive: true, force: true });
    const cat = await fd.post('/gallery/categories', { name: { sr: 'Sobe', en: 'Rooms' } }, fd.manager);
    expect(cat.status).toBe(201);
    categoryId = cat.body.id;
  }

  const server = () => fd.app.getHttpServer();
  const upload = (body: Buffer | string, opts: { type?: string; cookie?: string; category?: string } = {}) =>
    request(server())
      .post(`/gallery/photos?categoryId=${opts.category ?? categoryId}`)
      .set('Cookie', opts.cookie ?? fd.owner)
      .set('Content-Type', opts.type ?? 'image/jpeg')
      .send(body);
  const photoRows = () => fd.sql<{ id: string; is_cover: boolean }>(`SELECT id, is_cover FROM gallery_photo ORDER BY position`);
  const edit = (id: string, body: Record<string, unknown>, cookie = fd.manager) =>
    fd.put(`/gallery/photos/${id}`, { categoryId, caption: {}, ...body }, cookie);

  describe('with hotel.website', () => {
    beforeEach(() => setUp());

    it('a JPEG with GPS: 201, a draft with two WebP sizes on disk; /media serves a size, never the original', async () => {
      const res = await upload(PHOTO);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        categoryId,
        caption: {},
        isCover: false,
        originalSha256: sha(PHOTO),
        bytes: PHOTO.length,
        width: 1200,
        height: 2000,
      });
      const variants = res.body.variants as Array<{ size: number; sha256: string; bytes: number }>;
      expect(variants.map((v) => v.size)).toEqual([480, 960]);
      expect(files()).toEqual([at(sha(PHOTO)), ...variants.map((v) => at(v.sha256))].sort());

      const list = await fd.get('/gallery', fd.receptionist);
      expect(list.status).toBe(200);
      expect(list.body.categories).toEqual([{ id: categoryId, name: { sr: 'Sobe', en: 'Rooms' }, position: 1 }]);
      expect(list.body.photos).toEqual([res.body]);
      expect(list.body.usedBytes).toBe(PHOTO.length + variants.reduce((n, v) => n + v.bytes, 0));

      const media = await fd.get(`/media/${variants[0].sha256}`, fd.housekeeping);
      expect(media.status).toBe(200);
      expect(media.headers['content-type']).toBe('image/webp');
      expect(sha(media.body as Buffer)).toBe(variants[0].sha256);
      // The original keeps its EXIF (GPS): it is on disk but never served.
      expect((await fd.get(`/media/${sha(PHOTO)}`)).body.code).toBe('media_not_found');
      expect((await fd.get('/media/not-a-hash')).status).toBe(404);
    });

    it('the same file twice: the same photo (200) and one file per hash on disk', async () => {
      const first = await upload(PHOTO);
      const again = await upload(Buffer.from(PHOTO));
      expect([first.status, again.status]).toEqual([201, 200]);
      expect(again.body.id).toBe(first.body.id);
      expect(files()).toHaveLength(1 + first.body.variants.length);
      expect(await photoRows()).toHaveLength(1);
    });

    it('text sent as image/jpeg: 422 not_an_image, nothing on disk or in the table', async () => {
      const res = await upload('ovo nije slika');
      expect([res.status, res.body.code]).toEqual([422, 'not_an_image']);
      expect(files()).toEqual([]);
      expect(await photoRows()).toEqual([]);
    });

    it('20 MB + 1 byte: 413; exactly 20 MB reaches the image check', async () => {
      const over = await upload(Buffer.alloc(20 * MB + 1));
      expect(over.status).toBe(413);
      const limit = await upload(Buffer.alloc(20 * MB));
      expect([limit.status, limit.body.code]).toEqual([422, 'not_an_image']);
      expect(files()).toEqual([]);
    });

    it('past gallery_storage_gb: 403 limit_exceeded and nothing on disk; under it the same upload passes', async () => {
      const [{ id: propertyId }] = await fd.sql<{ id: string }>(`SELECT id FROM property`);
      // A photo already holding all but 1 kB of the 1 GiB.
      await fd.sql(
        `INSERT INTO gallery_photo (property_id, category_id, position, original_sha256, bytes, width, height)
         VALUES ($1, $2, 1, $3, $4, 1000, 1000)`,
        [propertyId, categoryId, 'f'.repeat(64), 2 ** 30 - 1024],
      );
      const refused = await upload(PHOTO);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'limit_exceeded', details: { key: 'gallery_storage_gb', limit: 1, wanted: 2 } });
      expect(files()).toEqual([]);
      expect(await photoRows()).toHaveLength(1);

      await fd.sql(`UPDATE gallery_photo SET bytes = 1024`);
      expect((await upload(PHOTO)).status).toBe(201);
    });

    it('a second cover takes it from the first; a PUT without isCover keeps it', async () => {
      const a = (await upload(PHOTO)).body.id;
      const b = (await upload(await png(1000, 700), { type: 'image/png' })).body.id;
      expect((await edit(a, { caption: { sr: 'Fasada' }, isCover: true })).body.isCover).toBe(true);
      const second = await edit(b, { caption: { sr: 'Bazen' }, isCover: true });
      expect([second.status, second.body.isCover]).toEqual([200, true]);
      expect(await photoRows()).toEqual([
        { id: a, is_cover: false },
        { id: b, is_cover: true },
      ]);
      const captionOnly = await edit(b, { caption: { sr: 'Bazen leti', en: 'Pool in summer' } });
      expect(captionOnly.body).toMatchObject({ isCover: true, caption: { sr: 'Bazen leti', en: 'Pool in summer' } });
    });

    it('caption: blank sr leaves a draft; over 500 characters, an unknown category or unit type is 422', async () => {
      const id = (await upload(PHOTO)).body.id;
      const draft = await edit(id, { caption: { sr: '  ', en: 'Facade' } });
      expect([draft.status, draft.body.caption]).toEqual([200, { en: 'Facade' }]);
      for (const [body, field] of [
        [{ caption: { sr: 'x'.repeat(501) } }, 'caption'],
        [{ categoryId: ZERO_UUID }, 'categoryId'],
        [{ unitTypeId: ZERO_UUID }, 'unitTypeId'],
        [{ isCover: 'da' }, 'isCover'],
      ] as const) {
        const res = await edit(id, body);
        expect([field, res.status, res.body.details]).toEqual([field, 422, { field }]);
      }
      const { typeId, unitIds } = await fd.pricedType('DBL', 1);
      const room = await edit(id, { caption: { sr: 'Dvokrevetna' }, unitTypeId: typeId, unitId: unitIds[0] });
      expect(room.body).toMatchObject({ unitTypeId: typeId, unitId: unitIds[0] });
      // A new file (the same one again would answer with its photo before the category is read).
      const elsewhere = await upload(await png(1000, 700), { type: 'image/png', category: ZERO_UUID });
      expect([elsewhere.status, elsewhere.body.details]).toEqual([422, { field: 'categoryId' }]);
    });

    it('PUT /gallery/order sets the order; a list made before an upload is 422', async () => {
      const a = (await upload(PHOTO)).body.id;
      const b = (await upload(await png(1000, 700), { type: 'image/png' })).body.id;
      const ordered = await fd.put('/gallery/order', { photoIds: [b, a] });
      expect(ordered.status).toBe(200);
      expect(ordered.body.photos.map((p: { id: string }) => p.id)).toEqual([b, a]);
      const stale = await fd.put('/gallery/order', { photoIds: [a] });
      expect([stale.status, stale.body.details]).toEqual([422, { field: 'photoIds' }]);
      expect((await photoRows()).map((r) => r.id)).toEqual([b, a]);
    });

    it('DELETE removes the photo, its sizes and the original file (EXIF/GPS); the WebP files stay', async () => {
      const photo = (await upload(PHOTO)).body;
      const sizes = (photo.variants as Array<{ sha256: string }>).map((v) => at(v.sha256));
      expect(files()).toContain(at(sha(PHOTO)));
      const res = await fd.del(`/gallery/photos/${photo.id}`, fd.owner);
      expect(res.status).toBe(204);
      expect(await photoRows()).toEqual([]);
      expect(await fd.sql(`SELECT 1 FROM gallery_variant`)).toEqual([]);
      expect(files()).toEqual(sizes.sort());
      expect((await fd.get(`/media/${photo.variants[0].sha256}`)).status).toBe(404);
      expect((await fd.del(`/gallery/photos/${photo.id}`, fd.owner)).body.code).toBe('photo_not_found');
    });

    it('DELETE keeps an original that is also a size of another photo (a WebP size downloaded and uploaded again)', async () => {
      const a = (await upload(PHOTO)).body;
      const size480 = (a.variants as Array<{ size: number; sha256: string }>).find((v) => v.size === 480)!.sha256;
      const again = await upload(readFileSync(join(MEDIA, at(size480))), { type: 'image/webp' });
      expect([again.status, again.body.originalSha256]).toEqual([201, size480]);
      expect((await fd.del(`/gallery/photos/${again.body.id}`, fd.owner)).status).toBe(204);
      expect(files()).toContain(at(size480));
      const served = await fd.get(`/media/${size480}`);
      expect([served.status, sha(served.body as Buffer)]).toEqual([200, size480]);
    });

    it('a failed file delete after the row is gone: still 204, the photo is gone, the log names the file', async () => {
      const photo = (await upload(PHOTO)).body;
      const remove = jest
        .spyOn(fd.app.get(MediaStore), 'remove')
        .mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        const res = await fd.del(`/gallery/photos/${photo.id}`, fd.owner);
        expect(res.status).toBe(204);
        expect(remove).toHaveBeenCalledWith(sha(PHOTO));
        expect(await photoRows()).toEqual([]);
        expect(files()).toContain(at(sha(PHOTO)));
        expect(logged).toHaveBeenCalledWith(
          `Original file ${sha(PHOTO)} of deleted photo ${photo.id} was not deleted (EACCES); delete it by hand`,
        );
      } finally {
        remove.mockRestore();
        logged.mockRestore();
      }
    });

    it('DELETE keeps the original file while another row (another property) names the same file', async () => {
      const photo = (await upload(PHOTO)).body;
      // UNIQUE (property_id, original_sha256) and one property per installation leave no second row
      // today; the singleton index is lifted for this test only, to reach the reference check.
      await fd.sql(`DROP INDEX property_singleton`);
      let other: string | undefined;
      try {
        [{ id: other }] = await fd.sql<{ id: string }>(`INSERT INTO property (name) VALUES ('Drugi objekat') RETURNING id`);
        const [{ id: otherCategory }] = await fd.sql<{ id: string }>(
          `INSERT INTO gallery_category (property_id, name, position) VALUES ($1, '{"sr":"Drugo"}', 1) RETURNING id`,
          [other],
        );
        await fd.sql(
          `INSERT INTO gallery_photo (property_id, category_id, position, original_sha256, bytes, width, height)
           VALUES ($1, $2, 1, $3, $4, 1200, 2000)`,
          [other, otherCategory, sha(PHOTO), PHOTO.length],
        );
        expect((await fd.del(`/gallery/photos/${photo.id}`, fd.owner)).status).toBe(204);
        expect(files()).toContain(at(sha(PHOTO)));

        // The last row naming it goes: so does the file.
        await fd.sql(`DELETE FROM gallery_photo WHERE property_id = $1`, [other]);
        const again = (await upload(PHOTO)).body;
        expect((await fd.del(`/gallery/photos/${again.id}`, fd.owner)).status).toBe(204);
        expect(files()).not.toContain(at(sha(PHOTO)));
      } finally {
        // Even when an expect above failed: the index must come back for every later suite.
        if (other) {
          await fd.sql(`DELETE FROM gallery_photo WHERE property_id = $1`, [other]);
          await fd.sql(`DELETE FROM gallery_category WHERE property_id = $1`, [other]);
          await fd.sql(`DELETE FROM property WHERE id = $1`, [other]);
        }
        await fd.sql(`CREATE UNIQUE INDEX IF NOT EXISTS property_singleton ON property ((true))`);
      }
    });

    it('categories: a name needs sr; a PUT renames', async () => {
      expect((await fd.post('/gallery/categories', { name: { en: 'Pool' } }, fd.manager)).body.details).toEqual({ field: 'name' });
      const renamed = await fd.put(`/gallery/categories/${categoryId}`, { name: { sr: 'Smeštaj' } });
      expect(renamed.body).toEqual({ id: categoryId, name: { sr: 'Smeštaj' }, position: 1 });
      expect((await fd.put(`/gallery/categories/${ZERO_UUID}`, { name: { sr: 'X' } })).status).toBe(404);
    });

    it('receptionist and housekeeping see the gallery but change nothing (403 forbidden_role)', async () => {
      const id = (await upload(PHOTO)).body.id;
      for (const cookie of [fd.receptionist, fd.housekeeping]) {
        expect((await fd.get('/gallery', cookie)).status).toBe(200);
        const writes = [
          await upload(await png(1000, 700), { type: 'image/png', cookie }),
          await edit(id, { caption: { sr: 'X' } }, cookie),
          await fd.del(`/gallery/photos/${id}`, cookie),
          await fd.put('/gallery/order', { photoIds: [id] }, cookie),
          await fd.post('/gallery/categories', { name: { sr: 'X' } }, cookie),
        ];
        expect(writes.map((w) => w.body.code)).toEqual(Array(5).fill('forbidden_role'));
      }
      expect(await photoRows()).toHaveLength(1);
      expect(files()).toHaveLength(3);
    });

    it('POST /gallery/photos from another origin: 403 origin_refused, nothing written; from the front desk: 201', async () => {
      const send = (origin: string) =>
        request(server())
          .post(`/gallery/photos?categoryId=${categoryId}`)
          .set('Cookie', fd.owner)
          .set('X-Forwarded-Host', FRONT_DESK)
          .set('Origin', origin)
          .set('Content-Type', 'image/jpeg')
          .send(PHOTO);
      const foreign = await send('http://192.168.1.199:3100');
      expect([foreign.status, foreign.body.code]).toEqual([403, 'origin_refused']);
      expect(await photoRows()).toEqual([]);
      expect(files()).toEqual([]);
      expect((await send(`http://${FRONT_DESK}`)).status).toBe(201);
    });
  });

  it('without gallery_storage_gb in the licence an upload is refused: an unknown limit is closed', async () => {
    await setUp({ modules: WEBSITE.modules, limits: { rooms: 20, users: 10 } });
    const res = await upload(PHOTO);
    expect([res.status, res.body.code]).toEqual([403, 'limit_exceeded']);
    expect(files()).toEqual([]);
  });

  it('without hotel.website: 403 module_not_licensed', async () => {
    await fd.reset();
    expect((await fd.get('/gallery')).body.code).toBe('module_not_licensed');
    expect((await upload(PHOTO, { category: ZERO_UUID })).body.code).toBe('module_not_licensed');
  });
});
