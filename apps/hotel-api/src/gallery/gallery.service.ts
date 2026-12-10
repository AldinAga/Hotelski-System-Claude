import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { asBody, isUuid, localized, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import type { LocalizedText } from '../db/schema';
import { DB, type Db, type Tx } from '../db/tokens';
import { LicenceService } from '../licensing/licence.service';
import { ImagePipeline } from './image-pipeline';
import { MediaStore } from './media-store';

export const WEBSITE_MODULE = 'hotel.website';

/**
 * One key for the whole installation (not per property): uploads run one at a
 * time, so two cannot both fit under the storage limit, and dropping an original
 * file cannot race an upload of the same file.
 */
export const GALLERY_LOCK_KEY = 7_301_025;

/** The hub protocol caps a photo caption at 500 characters (packages/hub-protocol site.ts). */
const CAPTION_MAX = 500;

const GIB = 2 ** 30;

// A type alias, not an interface: rows read straight into it must fit Record<string, unknown>.
export type CategoryView = {
  id: string;
  name: Partial<LocalizedText>;
  position: number;
};

export interface PhotoView {
  id: string;
  categoryId: string;
  unitTypeId: string | null;
  unitId: string | null;
  /** {} or without `sr`: a draft, left out of the website. */
  caption: Partial<LocalizedText>;
  isCover: boolean;
  position: number;
  originalSha256: string;
  bytes: number;
  width: number;
  height: number;
  /** WebP widths, smallest first; GET /media/:sha256 serves them. */
  variants: Array<{ size: number; sha256: string; bytes: number }>;
  createdAt: string;
}

export interface GalleryView {
  categories: CategoryView[];
  photos: PhotoView[];
  /** Originals and variants together, what the storage limit counts. */
  usedBytes: number;
}

type PhotoRow = {
  id: string;
  category_id: string;
  unit_type_id: string | null;
  unit_id: string | null;
  caption: Partial<LocalizedText>;
  is_cover: boolean;
  position: number;
  original_sha256: string;
  bytes: string;
  width: number;
  height: number;
  variants: Array<{ size: number; sha256: string; bytes: number }>;
  created_at: string;
};

const SELECT_PHOTO = sql`
  SELECT p.id, p.category_id, p.unit_type_id, p.unit_id, p.caption, p.is_cover, p.position, p.original_sha256,
         p.bytes::text AS bytes, p.width, p.height, p.created_at,
         coalesce((SELECT json_agg(json_build_object('size', v.size, 'sha256', v.sha256, 'bytes', v.bytes) ORDER BY v.size)
                     FROM gallery_variant v WHERE v.property_id = p.property_id AND v.photo_id = p.id), '[]') AS variants
    FROM gallery_photo p`;

function photoView(r: PhotoRow): PhotoView {
  return {
    id: r.id,
    categoryId: r.category_id,
    unitTypeId: r.unit_type_id,
    unitId: r.unit_id,
    caption: r.caption,
    isCover: r.is_cover,
    position: r.position,
    originalSha256: r.original_sha256,
    bytes: Number(r.bytes),
    width: r.width,
    height: r.height,
    variants: r.variants.map((v) => ({ size: v.size, sha256: v.sha256, bytes: Number(v.bytes) })),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

const photoNotFound = () => new DomainError('photo_not_found', 'Fotografija ne postoji.', 404);
const categoryNotFound = () => new DomainError('category_not_found', 'Kategorija ne postoji.', 404);

/** {sr?, en?} with each text at most CAPTION_MAX characters; blank sr makes a draft. */
function caption(value: unknown): Partial<LocalizedText> {
  const c = localized(value, 'caption', false) ?? {};
  if ((c.sr?.length ?? 0) > CAPTION_MAX || (c.en?.length ?? 0) > CAPTION_MAX) throw validationFailed('caption');
  return c;
}

/** An optional id: absent or null is null. */
function optionalId(b: Body, field: string): string | null {
  const v = b[field];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !isUuid(v)) throw validationFailed(field);
  return v;
}

/**
 * PUT /gallery/order: `photoIds` must name every photo of the property exactly
 * once, so an order made from a stale list (a photo added or deleted since) is
 * refused instead of leaving positions half-set.
 */
export function parseOrder(body: unknown, existing: readonly string[]): string[] {
  const ids = asBody(body).photoIds;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !isUuid(id))) throw validationFailed('photoIds');
  const set = new Set(ids as string[]);
  if (set.size !== ids.length || set.size !== existing.length || existing.some((id) => !set.has(id))) {
    throw validationFailed('photoIds');
  }
  return ids as string[];
}

/** The licence limit gallery_storage_gb is whole GiB: any part of one counts as one. */
export function storageGb(bytes: number): number {
  return Math.ceil(bytes / GIB);
}

/**
 * The property's photo gallery (spec §6.1). Uploads go through ImagePipeline
 * (WebP widths without metadata) and MediaStore (files by hash); the tables
 * hold captions, categories, order and the cover. A disabled module never
 * deletes data.
 */
@Injectable()
export class GalleryService {
  private readonly logger = new Logger(GalleryService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly licence: LicenceService,
    private readonly pipeline: ImagePipeline,
    private readonly media: MediaStore,
  ) {}

  async list(): Promise<GalleryView> {
    const propertyId = await this.property.id();
    return this.db.transaction((tx) => this.read(tx, propertyId), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  /**
   * A raw image into `categoryId`. The same file again answers with the photo
   * it already is (created: false). Nothing is written to disk before the
   * storage limit has passed.
   */
  async upload(data: unknown, categoryId: unknown, actor: AuthUser): Promise<{ created: boolean; view: PhotoView }> {
    // Without an image Content-Type the raw parser leaves no Buffer (src/http.ts refuses those first).
    if (!Buffer.isBuffer(data) || data.length === 0) {
      throw new DomainError('not_an_image', 'Datoteka nije slika u formatu JPEG, PNG ili WebP.', 422);
    }
    if (typeof categoryId !== 'string' || !isUuid(categoryId)) throw validationFailed('categoryId');
    const image = await this.pipeline.process(data);
    const propertyId = await this.property.id();

    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${GALLERY_LOCK_KEY})`);
      const { rows: same } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM gallery_photo WHERE property_id = ${propertyId} AND original_sha256 = ${image.original.sha256}`,
      );
      if (same[0]) return { created: false, view: await this.readPhoto(tx, propertyId, same[0].id) };
      await this.assertCategory(tx, propertyId, categoryId);

      const adding = data.length + image.variants.reduce((n, v) => n + v.bytes, 0);
      this.licence.assertLimit('gallery_storage_gb', storageGb((await this.usedBytes(tx, propertyId)) + adding));

      // shortcut: files are written before the rows commit; a failed insert leaves unreferenced files (same hash next time).
      await this.media.put(image.original.sha256, data);
      for (const v of image.variants) await this.media.put(v.sha256, v.data);

      const { rows } = await tx.execute<{ id: string }>(sql`
        INSERT INTO gallery_photo (property_id, category_id, position, original_sha256, bytes, width, height)
        VALUES (${propertyId}, ${categoryId},
                (SELECT coalesce(max(position), 0) + 1 FROM gallery_photo WHERE property_id = ${propertyId}),
                ${image.original.sha256}, ${data.length}, ${image.original.width}, ${image.original.height})
        RETURNING id`);
      const id = rows[0].id;
      for (const v of image.variants) {
        await tx.execute(sql`
          INSERT INTO gallery_variant (property_id, photo_id, size, sha256, bytes)
          VALUES (${propertyId}, ${id}, ${v.size}, ${v.sha256}, ${v.bytes})`);
      }
      const view = await this.readPhoto(tx, propertyId, id);
      await this.record(tx, actor, propertyId, 'gallery.photo_uploaded', 'gallery_photo', id, undefined, view);
      return { created: true, view };
    });
  }

  /** Caption, category, unit type, unit; isCover true takes the cover from any other photo, false drops it, absent keeps it. */
  async updatePhoto(id: string, body: unknown, actor: AuthUser): Promise<PhotoView> {
    if (!isUuid(id)) throw photoNotFound();
    const b = asBody(body);
    const text = caption(b.caption);
    if (typeof b.categoryId !== 'string' || !isUuid(b.categoryId)) throw validationFailed('categoryId');
    const categoryId = b.categoryId;
    const unitTypeId = optionalId(b, 'unitTypeId');
    const unitId = optionalId(b, 'unitId');
    if (b.isCover !== undefined && typeof b.isCover !== 'boolean') throw validationFailed('isCover');
    const isCover = b.isCover as boolean | undefined;
    const propertyId = await this.property.id();

    return this.db.transaction(async (tx) => {
      const { rows: locked } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM gallery_photo WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!locked[0]) throw photoNotFound();
      await this.assertCategory(tx, propertyId, categoryId);
      if (unitTypeId && !(await this.exists(tx, sql`SELECT 1 FROM unit_type WHERE property_id = ${propertyId} AND id = ${unitTypeId}`))) {
        throw validationFailed('unitTypeId');
      }
      if (unitId && !(await this.exists(tx, sql`SELECT 1 FROM unit WHERE property_id = ${propertyId} AND id = ${unitId}`))) {
        throw validationFailed('unitId');
      }
      const before = await this.readPhoto(tx, propertyId, id);
      // The old cover is cleared first: the partial unique index allows one cover at any moment.
      if (isCover === true) {
        await tx.execute(sql`UPDATE gallery_photo SET is_cover = false WHERE property_id = ${propertyId} AND is_cover AND id <> ${id}`);
      }
      await tx.execute(sql`
        UPDATE gallery_photo
           SET caption = ${JSON.stringify(text)}::jsonb, category_id = ${categoryId}, unit_type_id = ${unitTypeId}, unit_id = ${unitId},
               is_cover = coalesce(${isCover ?? null}::boolean, is_cover)
         WHERE id = ${id} AND property_id = ${propertyId}`);
      const after = await this.readPhoto(tx, propertyId, id);
      await this.record(tx, actor, propertyId, 'gallery.photo_updated', 'gallery_photo', id, before, after);
      return after;
    });
  }

  async deletePhoto(id: string, actor: AuthUser): Promise<void> {
    if (!isUuid(id)) throw photoNotFound();
    const propertyId = await this.property.id();
    const original = await this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM gallery_photo WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!rows[0]) throw photoNotFound();
      const before = await this.readPhoto(tx, propertyId, id);
      // The variant rows go with it (ON DELETE CASCADE).
      await tx.execute(sql`DELETE FROM gallery_photo WHERE id = ${id} AND property_id = ${propertyId}`);
      await this.record(tx, actor, propertyId, 'gallery.photo_deleted', 'gallery_photo', id, before, undefined);
      return before.originalSha256;
    });
    try {
      await this.dropOriginal(original);
    } catch (err) {
      // The photo is gone (committed): the answer stays 204, and the file left behind is named for a manual delete.
      const code = (err as NodeJS.ErrnoException).code ?? (err as Error).name;
      this.logger.error(`Original file ${original} of deleted photo ${id} was not deleted (${code}); delete it by hand`);
    }
  }

  /**
   * The original keeps the camera's EXIF (GPS position), so its file goes once no
   * row names that file: no photo as its original and no size (a WebP size
   * downloaded and uploaded again is another photo's original with the same hash).
   * The WebP sizes carry no metadata and stay: a published site version may still
   * name them (MediaStore).
   */
  private async dropOriginal(sha: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // The upload lock: an upload of the same file cannot write it back between the check and the unlink.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${GALLERY_LOCK_KEY})`);
      const named = await this.exists(
        tx,
        sql`SELECT 1 FROM gallery_photo WHERE original_sha256 = ${sha} UNION ALL SELECT 1 FROM gallery_variant WHERE sha256 = ${sha}`,
      );
      if (!named) await this.media.remove(sha);
    });
  }

  /** Sets the order of all photos; answers with the whole gallery. */
  async order(body: unknown, actor: AuthUser): Promise<GalleryView> {
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM gallery_photo WHERE property_id = ${propertyId} ORDER BY position FOR UPDATE`,
      );
      const ids = parseOrder(body, rows.map((r) => r.id));
      // Every id was checked as a uuid by parseOrder.
      await tx.execute(sql`
        UPDATE gallery_photo p SET position = o.n
          FROM unnest(${`{${ids.join(',')}}`}::uuid[]) WITH ORDINALITY AS o(id, n)
         WHERE p.property_id = ${propertyId} AND p.id = o.id`);
      await this.record(tx, actor, propertyId, 'gallery.photos_ordered', 'property', propertyId, rows.map((r) => r.id), ids);
      return this.read(tx, propertyId);
    });
  }

  async createCategory(body: unknown, actor: AuthUser): Promise<CategoryView> {
    const name = localized(asBody(body).name, 'name', true);
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<CategoryView>(sql`
        INSERT INTO gallery_category (property_id, name, position)
        VALUES (${propertyId}, ${JSON.stringify(name)}::jsonb,
                (SELECT coalesce(max(position), 0) + 1 FROM gallery_category WHERE property_id = ${propertyId}))
        RETURNING id, name, position`);
      await this.record(tx, actor, propertyId, 'gallery.category_created', 'gallery_category', rows[0].id, undefined, rows[0]);
      return rows[0];
    });
  }

  async updateCategory(id: string, body: unknown, actor: AuthUser): Promise<CategoryView> {
    if (!isUuid(id)) throw categoryNotFound();
    const name = localized(asBody(body).name, 'name', true);
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      const { rows: before } = await tx.execute<CategoryView>(
        sql`SELECT id, name, position FROM gallery_category WHERE id = ${id} AND property_id = ${propertyId} FOR UPDATE`,
      );
      if (!before[0]) throw categoryNotFound();
      const { rows } = await tx.execute<CategoryView>(sql`
        UPDATE gallery_category SET name = ${JSON.stringify(name)}::jsonb
         WHERE id = ${id} AND property_id = ${propertyId}
         RETURNING id, name, position`);
      await this.record(tx, actor, propertyId, 'gallery.category_updated', 'gallery_category', id, before[0], rows[0]);
      return rows[0];
    });
  }

  /** A WebP size of one of this property's photos, or null. Originals are never served (they keep their EXIF). */
  async variantFile(sha: string): Promise<Buffer | null> {
    if (!/^[0-9a-f]{64}$/.test(sha)) return null;
    const propertyId = await this.property.id();
    const { rows } = await this.db.execute<{ one: number }>(
      sql`SELECT 1 AS one FROM gallery_variant WHERE property_id = ${propertyId} AND sha256 = ${sha} LIMIT 1`,
    );
    return rows[0] ? this.media.get(sha) : null;
  }

  private async read(tx: Tx, propertyId: string): Promise<GalleryView> {
    const { rows: categories } = await tx.execute<CategoryView>(
      sql`SELECT id, name, position FROM gallery_category WHERE property_id = ${propertyId} ORDER BY position, id`,
    );
    const { rows: photos } = await tx.execute<PhotoRow>(sql`${SELECT_PHOTO} WHERE p.property_id = ${propertyId} ORDER BY p.position, p.id`);
    return { categories, photos: photos.map(photoView), usedBytes: await this.usedBytes(tx, propertyId) };
  }

  private async readPhoto(tx: Tx, propertyId: string, id: string): Promise<PhotoView> {
    const { rows } = await tx.execute<PhotoRow>(sql`${SELECT_PHOTO} WHERE p.property_id = ${propertyId} AND p.id = ${id}`);
    return photoView(rows[0]);
  }

  private async usedBytes(tx: Tx, propertyId: string): Promise<number> {
    const { rows } = await tx.execute<{ n: string }>(sql`
      SELECT ((SELECT coalesce(sum(bytes), 0) FROM gallery_photo WHERE property_id = ${propertyId})
            + (SELECT coalesce(sum(bytes), 0) FROM gallery_variant WHERE property_id = ${propertyId}))::text AS n`);
    return Number(rows[0].n);
  }

  private async assertCategory(tx: Tx, propertyId: string, categoryId: string): Promise<void> {
    if (!(await this.exists(tx, sql`SELECT 1 FROM gallery_category WHERE property_id = ${propertyId} AND id = ${categoryId}`))) {
      throw validationFailed('categoryId');
    }
  }

  private async exists(tx: Tx, query: SQL): Promise<boolean> {
    const { rows } = await tx.execute(query);
    return rows.length > 0;
  }

  private record(tx: Tx, actor: AuthUser, propertyId: string, action: string, entity: string, entityId: string, before: unknown, after: unknown) {
    return this.audit.record(tx, { propertyId, actorUserId: actor.id, action, entity, entityId, before, after });
  }
}
