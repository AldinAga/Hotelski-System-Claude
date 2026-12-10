import type request from 'supertest';
import { startFrontDesk, type FrontDesk } from './front-desk';

// Website content (phase 3, Task 8): settings, pages and blocks behind
// hotel.website, the version check on blocks and the preview package.

const WEBSITE = {
  modules: ['hotel.core', 'hotel.folio', 'hotel.website'],
  limits: { rooms: 20, users: 10, website_languages: 2 },
};
const H = (c: string) => c.repeat(64);

describe('site content (e2e)', () => {
  let fd: FrontDesk;

  beforeAll(async () => {
    fd = await startFrontDesk();
  });
  afterAll(() => fd.close());

  const site = async () => {
    const res = await fd.get('/site', fd.manager);
    expect(res.status).toBe(200);
    return res.body as {
      version: number;
      logoPhotoId: string | null;
      languages: string[];
      pages: Array<{ id: string; slug: string; isHome: boolean; blocks: Array<Record<string, unknown>> }>;
    };
  };
  const home = async () => (await site()).pages.find((p) => p.isHome)!;
  const putBlocks = (pageId: string, body: object, cookie = fd.manager) => fd.put(`/site/pages/${pageId}/blocks`, body, cookie);
  const SETTINGS = {
    theme: 'retreat',
    colors: { primary: '#123456', accent: '#abcdef' },
    fonts: { heading: 'Fraunces', body: 'Inter' },
    logoPhotoId: null,
    languages: ['sr', 'en'],
    domain: null,
  };

  /**
   * Holds the site_settings row FOR UPDATE, starts each request only after all earlier ones wait on a
   * lock (so they queue on it in this order), then releases the row and returns the answers.
   */
  async function inOrderOnHeldSettings(fire: Array<() => PromiseLike<request.Response>>): Promise<request.Response[]> {
    await site(); // the settings row exists, committed
    const holder = await fd.ta.testDb.pool.connect();
    const started: Array<PromiseLike<request.Response>> = [];
    try {
      await holder.query('BEGIN');
      const { rows } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await holder.query('SELECT 1 FROM site_settings FOR UPDATE');
      for (const [i, f] of fire.entries()) {
        // A supertest request is sent only once something calls then().
        started.push(Promise.resolve(f()));
        const deadline = Date.now() + 5_000;
        for (;;) {
          const [{ waiting }] = await fd.sql<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> $1`,
            [rows[0].pid],
          );
          if (waiting >= i + 1) break;
          if (Date.now() > deadline) throw new Error(`barrier: only ${waiting} of ${i + 1} requests wait on a lock`);
          await new Promise<void>((r) => setTimeout(r, 20));
        }
      }
    } finally {
      await holder.query('COMMIT');
      holder.release();
    }
    return Promise.all(started);
  }

  /** A captioned photo with one WebP size, written straight to the gallery tables. */
  async function photo(caption: object): Promise<string> {
    const [{ id: propertyId }] = await fd.sql<{ id: string }>(`SELECT id FROM property`);
    const [cat] = await fd.sql<{ id: string }>(
      `INSERT INTO gallery_category (property_id, name, position) VALUES ($1, '{"sr":"Spolja"}', 1) RETURNING id`,
      [propertyId],
    );
    const [p] = await fd.sql<{ id: string }>(
      `INSERT INTO gallery_photo (property_id, category_id, caption, position, original_sha256, bytes, width, height)
       VALUES ($1, $2, $3, 1, $4, 1000, 1200, 800) RETURNING id`,
      [propertyId, cat.id, JSON.stringify(caption), H('e')],
    );
    await fd.sql(`INSERT INTO gallery_variant (property_id, photo_id, size, sha256, bytes) VALUES ($1, $2, 480, $3, 100)`, [propertyId, p.id, H('f')]);
    return p.id;
  }

  describe('with hotel.website', () => {
    beforeEach(() => fd.reset(WEBSITE));

    it('a new property gets a home page with hero, story, rooms, gallery and location, all without text', async () => {
      const s = await site();
      expect(s.version).toBe(1);
      expect(s.languages).toEqual(['sr', 'en']);
      expect(s.pages).toHaveLength(1);
      expect(s.pages[0]).toMatchObject({ slug: '', isHome: true });
      expect(s.pages[0].blocks.map((b) => b.kind)).toEqual(['hero', 'story', 'rooms', 'gallery', 'location']);
      // Nothing invented about the hotel: every text is empty.
      expect(JSON.stringify(s.pages[0].blocks)).not.toMatch(/"(sr|en)":/);
      // Reading again does not add a second home page.
      expect((await site()).pages).toHaveLength(1);
    });

    it('two edits of the blocks from the same version: the first saves, the second is 409 version_conflict', async () => {
      const page = await home();
      const s = await site();
      const first = await putBlocks(page.id, { version: s.version, blocks: [{ kind: 'text', hidden: false, text: { sr: 'Prva izmena' } }] });
      expect(first.status).toBe(200);
      expect(first.body.version).toBe(s.version + 1);
      const second = await putBlocks(page.id, { version: s.version, blocks: [{ kind: 'text', hidden: false, text: { sr: 'Druga izmena' } }] }, fd.owner);
      expect([second.status, second.body.code, second.body.details]).toEqual([409, 'version_conflict', { version: s.version + 1 }]);
      const after = await home();
      expect(after.blocks).toEqual([{ id: expect.any(String), kind: 'text', hidden: false, text: { sr: 'Prva izmena' } }]);
      // Block ids are kept when the editor sends them back.
      const again = await putBlocks(page.id, { version: s.version + 1, blocks: [{ ...after.blocks[0], hidden: true }] });
      expect(again.status).toBe(200);
      expect((await home()).blocks).toEqual([{ ...after.blocks[0], hidden: true }]);
    });

    it('a block save and a page delete waiting on the same site: no deadlock, the delete wins and the save is 409', async () => {
      const created = await fd.post('/site/pages', { slug: 'kontakt', title: { sr: 'Kontakt' } }, fd.manager);
      const pageId = created.body.pages[1].id as string;
      const version = created.body.version as number;
      // The delete queues on the held settings row first; the block save comes second. Saving with the page
      // locked before the settings row (the old order) deadlocks here every time: the delete, once it holds
      // the settings row, waits for the page the save holds, and the save waits for the settings row.
      const [del, save] = await inOrderOnHeldSettings([
        () => fd.del(`/site/pages/${pageId}`, fd.manager),
        () => putBlocks(pageId, { version, blocks: [{ kind: 'text', hidden: false, text: { sr: 'Tekst' } }] }, fd.owner),
      ]);
      expect([del.status, save.status, save.body.code]).toEqual([200, 409, 'version_conflict']);
      expect((await site()).pages.map((p) => p.slug)).toEqual(['']);
    });

    it('page limits of the hub protocol: a title over 300 characters 422, a 51st page 409 too_many_pages', async () => {
      const long = await fd.post('/site/pages', { slug: 'dugo', title: { sr: 'x'.repeat(301) } }, fd.manager);
      expect([long.status, long.body.details]).toEqual([422, { field: 'title' }]);
      expect((await fd.post('/site/pages', { slug: 'dugo', title: { sr: 'x'.repeat(300) } }, fd.manager)).status).toBe(201);
      const [{ id: propertyId }] = await fd.sql<{ id: string }>(`SELECT id FROM property`);
      // 50 pages in all: the home page, "dugo" and 48 more.
      await fd.sql(
        `INSERT INTO site_page (property_id, slug, position) SELECT $1, 'p-' || n, n + 10 FROM generate_series(1, 48) AS n`,
        [propertyId],
      );
      const over = await fd.post('/site/pages', { slug: 'jos-jedna', title: { sr: 'Još jedna' } }, fd.manager);
      expect([over.status, over.body.code]).toEqual([409, 'too_many_pages']);
    });

    it('a block of an unknown kind or with a bad field: 422 naming it, nothing saved', async () => {
      const page = await home();
      const { version } = await site();
      const unknown = await putBlocks(page.id, { version, blocks: [{ kind: 'carousel', hidden: false, title: { sr: 'X' } }] });
      expect([unknown.status, unknown.body.code, unknown.body.details]).toEqual([422, 'validation_failed', { field: 'blocks.0.kind' }]);
      const noText = await putBlocks(page.id, { version, blocks: [{ kind: 'hero', hidden: false, title: { sr: 'Naslov' } }, { kind: 'story', hidden: false, title: {} }] });
      expect([noText.status, noText.body.details]).toEqual([422, { field: 'blocks.1.text' }]);
      const missingPhoto = await putBlocks(page.id, { version, blocks: [{ kind: 'hero', hidden: false, title: {}, photo: '00000000-0000-4000-8000-000000000000' }] });
      expect([missingPhoto.status, missingPhoto.body.details]).toEqual([422, { field: 'blocks.0.photo' }]);
      expect((await site()).version).toBe(version);
      expect((await home()).blocks.map((b) => b.kind)).toEqual(['hero', 'story', 'rooms', 'gallery', 'location']);
    });

    it('a page slug with a space is 422, a duplicate 409 slug_taken; the home page cannot be deleted', async () => {
      const spaced = await fd.post('/site/pages', { slug: 'o nama', title: { sr: 'O nama' } }, fd.manager);
      expect([spaced.status, spaced.body.details]).toEqual([422, { field: 'slug' }]);
      const created = await fd.post('/site/pages', { slug: 'kontakt', title: { sr: 'Kontakt' } }, fd.manager);
      expect(created.status).toBe(201);
      expect(created.body.pages.map((p: { slug: string }) => p.slug)).toEqual(['', 'kontakt']);
      const duplicate = await fd.post('/site/pages', { slug: 'kontakt', title: { sr: 'Još jedan' } }, fd.manager);
      expect([duplicate.status, duplicate.body.code]).toEqual([409, 'slug_taken']);

      const contact = created.body.pages[1].id as string;
      const renamed = await fd.put(`/site/pages/${contact}`, { slug: 'pisite-nam', title: { sr: 'Pišite nam', en: 'Write to us' } });
      expect(renamed.status).toBe(200);
      const homeId = (await home()).id;
      expect((await fd.put(`/site/pages/${homeId}`, { slug: 'pocetna', title: { sr: 'Početna' } })).body.details).toEqual({ field: 'slug' });
      const homeDelete = await fd.del(`/site/pages/${homeId}`, fd.manager);
      expect([homeDelete.status, homeDelete.body.code]).toEqual([409, 'home_page_required']);
      const deleted = await fd.del(`/site/pages/${contact}`, fd.manager);
      expect(deleted.status).toBe(200);
      expect(deleted.body.pages).toHaveLength(1);
    });

    it('settings: saved and returned; a bad colour 422; the logo photo deleted in the gallery clears the logo', async () => {
      const logo = await photo({ sr: 'Logo hotela' });
      const saved = await fd.put('/site/settings', { ...SETTINGS, logoPhotoId: logo, domain: 'Hotel-Dunav.rs' });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ ...SETTINGS, logoPhotoId: logo, domain: 'hotel-dunav.rs' });
      expect((await fd.put('/site/settings', { ...SETTINGS, colors: { primary: 'red', accent: '#abcdef' } })).body.details).toEqual({ field: 'colors.primary' });
      expect((await fd.put('/site/settings', { ...SETTINGS, languages: ['en'] })).body.details).toEqual({ field: 'languages' });
      expect((await fd.put('/site/settings', { ...SETTINGS, domain: 'not a domain' })).body.details).toEqual({ field: 'domain' });
      // Font names end up in CSS: only letters, digits, spaces and hyphens.
      for (const heading of ['Inter;}body{color:red', 'Font"', 'x'.repeat(101)]) {
        expect((await fd.put('/site/settings', { ...SETTINGS, fonts: { heading, body: 'Inter' } })).body.details).toEqual({ field: 'fonts.heading' });
      }
      expect((await fd.put('/site/settings', { ...SETTINGS, fonts: { heading: 'Source Serif 4', body: 'IBM Plex-Sans' } })).status).toBe(200);

      expect((await fd.del(`/gallery/photos/${logo}`, fd.owner)).status).toBe(204);
      expect((await site()).logoPhotoId).toBeNull();
    });

    it('preview package: blocks, rooms and photos as the hub will get them; lang outside the package 422', async () => {
      const cover = await photo({ sr: 'Fasada' });
      const type = await fd.post('/unit-types', { code: 'DBL', name: { sr: 'Dvokrevetna' }, capacity: 2 }, fd.manager);
      expect(type.status).toBe(201);
      const page = await home();
      const { version } = await site();
      expect(
        (await putBlocks(page.id, { version, blocks: [{ kind: 'hero', hidden: false, title: { sr: 'Dobro došli' }, photo: cover }, { kind: 'story', hidden: true, title: {}, text: {} }] }))
          .status,
      ).toBe(200);

      const res = await fd.get('/site/preview-package?lang=en', fd.receptionist);
      expect(res.status).toBe(200);
      expect(res.body.languages).toEqual(['sr', 'en']);
      expect(res.body.pages[0].blocks).toEqual([{ id: expect.any(String), kind: 'hero', hidden: false, title: { sr: 'Dobro došli', en: 'Dobro došli' }, photo: cover }]);
      expect(res.body.rooms).toEqual([{ unitTypeId: type.body.id, name: { sr: 'Dvokrevetna', en: 'Dvokrevetna' }, description: {}, capacity: 2, photos: [] }]);
      expect(res.body.photos[cover]).toEqual({ caption: { sr: 'Fasada', en: 'Fasada' }, sizes: { '480': H('f') }, category: 'Spolja', width: 1200, height: 800 });
      expect(res.body.property.name).toBe('Test hotel');
      expect((await fd.get('/site/preview-package?lang=de')).body.details).toEqual({ field: 'lang' });
    });

    it('receptionist and housekeeping read the site but change nothing (403 forbidden_role)', async () => {
      const page = await home();
      const { version } = await site();
      for (const cookie of [fd.receptionist, fd.housekeeping]) {
        expect((await fd.get('/site', cookie)).status).toBe(200);
        const writes = [
          await fd.put('/site/settings', SETTINGS, cookie),
          await fd.post('/site/pages', { slug: 'kontakt', title: { sr: 'Kontakt' } }, cookie),
          await fd.put(`/site/pages/${page.id}`, { slug: '', title: { sr: 'X' } }, cookie),
          await fd.del(`/site/pages/${page.id}`, cookie),
          await putBlocks(page.id, { version, blocks: [] }, cookie),
        ];
        expect(writes.map((w) => [w.status, w.body.code])).toEqual(Array(5).fill([403, 'forbidden_role']));
      }
      expect((await site()).version).toBe(version);
    });
  });

  it('the licence limit website_languages decides the package languages; without the key only sr', async () => {
    await fd.reset({ ...WEBSITE, limits: { rooms: 20, users: 10, website_languages: 1 } });
    expect((await fd.get('/site/preview-package')).body.languages).toEqual(['sr']);
    await fd.reset(WEBSITE);
    expect((await fd.get('/site/preview-package')).body.languages).toEqual(['sr', 'en']);
    await fd.reset({ ...WEBSITE, limits: { rooms: 20, users: 10 } });
    expect((await fd.get('/site/preview-package')).body.languages).toEqual(['sr']);
  });

  it('without hotel.website: 403 module_not_licensed', async () => {
    await fd.reset();
    for (const res of [await fd.get('/site'), await fd.get('/site/preview-package'), await fd.put('/site/settings', SETTINGS)]) {
      expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
    }
  });
});
