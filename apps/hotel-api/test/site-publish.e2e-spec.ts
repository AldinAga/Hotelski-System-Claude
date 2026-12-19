import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SitePackage } from '@hotel/hub-protocol';
import { MediaStore } from '../src/gallery/media-store';
import { PAIR_CODE, startFakeHub, type FakeHub } from './fake-hub';
import { startFrontDesk, type FrontDesk } from './front-desk';

// Publishing the website (plan Task 11): images first, only those the hub
// lacks, then the version and its site.publish message in one transaction.

const WEBSITE = {
  modules: ['hotel.core', 'hotel.folio', 'hotel.website'],
  limits: { rooms: 20, users: 10, website_languages: 2 },
};
const MEDIA = mkdtempSync(join(tmpdir(), 'site-publish-media-'));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
// RIFF....WEBP: what the gallery stores; the fake hub only checks the hash.
const webp = (label: string) => Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1'), Buffer.from(label)]);

describe('site publish (e2e)', () => {
  let fd: FrontDesk;
  let hub: FakeHub;
  const images = [webp('facade'), webp('lobby')];
  const hashes = images.map(sha);

  beforeAll(async () => {
    // MediaStore reads it when the app is built.
    process.env.HOTEL_MEDIA_DIR = MEDIA;
    fd = await startFrontDesk();
    hub = await startFakeHub();
  });
  afterAll(async () => {
    await fd.close();
    await hub.close();
    rmSync(MEDIA, { recursive: true, force: true });
  });

  async function photo(file: Buffer, position: number): Promise<void> {
    const [{ id: propertyId }] = await fd.sql<{ id: string }>(`SELECT id FROM property`);
    const [cat] = await fd.sql<{ id: string }>(
      `INSERT INTO gallery_category (property_id, name, position) VALUES ($1, '{"sr":"Spolja"}', $2) RETURNING id`,
      [propertyId, position],
    );
    const [p] = await fd.sql<{ id: string }>(
      `INSERT INTO gallery_photo (property_id, category_id, caption, position, original_sha256, bytes, width, height)
       VALUES ($1, $2, '{"sr":"Fotografija"}', $3, $4, 1000, 1200, 800) RETURNING id`,
      [propertyId, cat.id, position, `${'e'.repeat(63)}${position}`],
    );
    await fd.sql(`INSERT INTO gallery_variant (property_id, photo_id, size, sha256, bytes) VALUES ($1, $2, 480, $3, $4)`, [
      propertyId,
      p.id,
      sha(file),
      file.length,
    ]);
    await fd.app.get(MediaStore).put(sha(file), file);
  }

  beforeEach(async () => {
    await fd.reset(WEBSITE);
    hub.reset();
    expect((await fd.post('/hub/pair', { hubUrl: hub.url, code: PAIR_CODE }, fd.owner)).status).toBe(201);
    await fd.sql(
      `INSERT INTO legal_profile (property_id, kind, address, city) SELECT id, 'natural_person', 'Kej oslobođenja 1', 'Novi Sad' FROM property`,
    );
    await photo(images[0], 1);
    await photo(images[1], 2);
  });

  const publish = (key: string, cookie = fd.manager) => fd.post('/site/publish', { key }, cookie);
  const versions = async () => fd.sql<{ version: number }>(`SELECT version FROM site_version ORDER BY version`);
  const siteMessages = () =>
    fd.sql<{ type: string; payload: { version: number; package?: SitePackage } }>(
      `SELECT type, payload FROM hub_outbox WHERE stream = 'site' ORDER BY created_at, id`,
    );

  it('objava šalje samo slike koje hub nema, pa tek onda site.publish', async () => {
    hub.blobs.add(hashes[0]);
    const res = await publish(randomUUID());
    expect([res.status, res.body]).toEqual([200, { version: 1 }]);

    expect(hub.missingAsked).toHaveLength(1);
    expect([...hub.missingAsked[0]].sort()).toEqual([...hashes].sort());
    expect(hub.uploads).toEqual([{ sha: hashes[1], type: 'image/webp' }]);

    const msgs = await siteMessages();
    expect(msgs.map((m) => [m.type, m.payload.version])).toEqual([['site.publish', 1]]);
    const sent = Object.values(msgs[0].payload.package!.photos).map((p) => p.sizes['480']);
    expect(sent.sort()).toEqual([...hashes].sort());
    expect(msgs[0].payload.package!.property).toMatchObject({ address: 'Kej oslobođenja 1', city: 'Novi Sad' });

    const v = await fd.get('/site/versions', fd.receptionist);
    expect(v.status).toBe(200);
    expect(v.body.live).toBe(1);
    expect(v.body.versions).toEqual([{ version: 1, publishedAt: expect.any(String), publishedBy: expect.any(String) }]);
  });

  it('neuspeh upload-a: nema site.publish poruke, verzija ostaje nacrt; ponovni pokušaj šalje samo ono što fali', async () => {
    hub.failUploads = true;
    const key = randomUUID();
    const res = await publish(key);
    expect([res.status, res.body.code]).toEqual([502, 'hub_unavailable']);
    expect(await versions()).toEqual([]);
    expect(await siteMessages()).toEqual([]);
    expect((await fd.get('/site/versions', fd.manager)).body).toEqual({ live: null, versions: [] });

    hub.failUploads = false;
    hub.blobs.add(hashes[0]);
    expect((await publish(key)).body).toEqual({ version: 1 });
    expect(hub.uploads.map((u) => u.sha)).toEqual([hashes[1]]);
    expect((await siteMessages()).map((m) => m.type)).toEqual(['site.publish']);
  });

  it('isti key ne pravi drugu verziju; nov key pravi sledeću', async () => {
    const key = randomUUID();
    expect((await publish(key)).body).toEqual({ version: 1 });
    expect((await publish(key)).body).toEqual({ version: 1 });
    expect(await versions()).toEqual([{ version: 1 }]);
    expect(await siteMessages()).toHaveLength(1);

    expect((await publish(randomUUID())).body).toEqual({ version: 2 });
    expect(await versions()).toEqual([{ version: 1 }, { version: 2 }]);
    // The second publish had nothing left to upload.
    expect(hub.uploads).toHaveLength(2);
  });

  it('bez adrese u pravnom profilu: 422 sa poljem, ništa se ne šalje', async () => {
    await fd.sql(`UPDATE legal_profile SET address = NULL`);
    const res = await publish(randomUUID());
    expect([res.status, res.body.code, res.body.details]).toEqual([422, 'validation_failed', { field: 'package.property.address' }]);
    expect(hub.missingAsked).toEqual([]);
    expect(await versions()).toEqual([]);
  });

  it('bez uparivanja sa hubom: 409 hub_not_paired', async () => {
    await fd.sql(`DELETE FROM hub_link`);
    const res = await publish(randomUUID());
    expect([res.status, res.body.code]).toEqual([409, 'hub_not_paired']);
  });

  it('vraćanje verzije šalje site.rollback; nepostojeća verzija je 404 i live ostaje', async () => {
    await publish(randomUUID());
    await publish(randomUUID());
    const back = await fd.post('/site/rollback', { version: 1 }, fd.owner);
    expect([back.status, back.body]).toEqual([200, { version: 1 }]);
    expect((await siteMessages()).map((m) => [m.type, m.payload.version])).toEqual([
      ['site.publish', 1],
      ['site.publish', 2],
      ['site.rollback', 1],
    ]);
    expect((await fd.get('/site/versions', fd.manager)).body.live).toBe(1);

    const missing = await fd.post('/site/rollback', { version: 9 }, fd.owner);
    expect([missing.status, missing.body.code]).toEqual([404, 'version_not_found']);
    expect((await fd.get('/site/versions', fd.manager)).body.live).toBe(1);
    expect(await siteMessages()).toHaveLength(3);
  });

  it('recepcioner ne objavljuje; bez hotel.website nema objave', async () => {
    expect((await publish(randomUUID(), fd.receptionist)).status).toBe(403);
    await fd.reset({ modules: ['hotel.core', 'hotel.folio'] });
    const res = await publish(randomUUID());
    expect([res.status, res.body.code]).toEqual([403, 'module_not_licensed']);
  });
});
