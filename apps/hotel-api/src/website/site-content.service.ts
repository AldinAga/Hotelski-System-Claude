import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { parseSitePackage, ProtocolError, SITE_THEMES, type Localized, type SiteBlock, type SitePackage, type SiteTheme } from '@hotel/hub-protocol';
import { sql } from 'drizzle-orm';
import type { AuthUser } from '../auth/sessions.service';
import { AuditService } from '../common/audit.service';
import { DomainError } from '../common/domain-error';
import { asBody, isUniqueViolation, isUuid, localized, validationFailed, type Body } from '../common/input';
import { PropertyContext } from '../common/property-context';
import { DB, type Db, type Tx } from '../db/tokens';
import { LicenceService } from '../licensing/licence.service';
import { buildSitePackage, packageLanguages, type SiteSource } from './site-package';

/** Languages the editor offers (plan: SR and EN in phase 3). */
const SITE_LANGUAGES = ['sr', 'en'];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Path segments the sites already use: a language prefix and the hub's own routes (booking, media, payment, portal).
// The one list is in docs/contracts/hub-protocol.md ("_t" never passes SLUG). Every two-letter slug is a
// possible language prefix, so none is allowed: hotel-hub-web reads a two-letter first segment as a language.
const RESERVED_SLUGS = new Set(['sr', 'en', 'b', 'media', 'api', 'internal', 'placanje', 'portal', '_t']);
const LANGUAGE_LIKE = /^[a-z]{2}$/;
const COLOR = /^#[0-9a-f]{6}$/;
// A font family name ends up in the themes' CSS: letters, digits, spaces and hyphens only.
const FONT = /^[A-Za-z0-9 -]{1,100}$/;
// The hub protocol's limits on pages (packages/hub-protocol site.ts).
const PAGE_TITLE_MAX = 300;
const PAGES_MAX = 50;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Every block kind starts empty: the site never invents a description of the hotel. */
const HOME_BLOCKS: Array<[SiteBlock['kind'], Record<string, unknown>]> = [
  ['hero', { title: {} }],
  ['story', { title: {}, text: {} }],
  ['rooms', { title: {} }],
  ['gallery', { title: {}, photos: [] }],
  ['location', { title: {} }],
];

export type PageView = { id: string; slug: string; title: Localized; position: number; isHome: boolean; blocks: SiteBlock[] };

export interface SiteView {
  version: number;
  theme: SiteTheme;
  colors: { primary: string; accent: string };
  fonts: { heading: string; body: string };
  logoPhotoId: string | null;
  languages: string[];
  domain: string | null;
  pages: PageView[];
}

type SettingsRow = {
  version: number;
  theme: SiteTheme;
  colors: { primary: string; accent: string };
  fonts: { heading: string; body: string };
  logo_photo_id: string | null;
  languages: string[];
  domain: string | null;
};
type PageRow = { id: string; slug: string; title: Localized; position: number; is_home: boolean };
type BlockRow = { id: string; page_id: string; kind: SiteBlock['kind']; hidden: boolean; content: Record<string, unknown> };

const pageNotFound = () => new DomainError('page_not_found', 'Stranica ne postoji.', 404);
const slugTaken = () => new DomainError('slug_taken', 'Stranica sa tom adresom već postoji.', 409);
const versionConflict = (version: number) =>
  new DomainError('version_conflict', 'Neko je u međuvremenu izmenio sajt; osvežite prikaz.', 409, { version });

/** A photo stub, only so the protocol parser accepts references to existing gallery photos. */
const STUB_PHOTO = { caption: {}, sizes: { '480': '0'.repeat(64) }, category: 'x', width: 1, height: 1 };

/**
 * PUT /site/pages/:id/blocks: the whole list, checked by the hub protocol's own
 * parser (packages/hub-protocol cannot be changed here and does not export the
 * block reader), so stored blocks are always publishable. A block without an id
 * gets one; `photoIds` are the gallery photos a block may name.
 */
export function parseBlocks(raw: unknown, photoIds: readonly string[]): SiteBlock[] {
  if (!Array.isArray(raw)) throw validationFailed('blocks');
  const blocks = raw.map((b, i) => {
    if (typeof b !== 'object' || b === null || Array.isArray(b)) throw validationFailed(`blocks.${i}`);
    const o = b as Body;
    if (o.id === undefined) return { ...o, id: randomUUID() };
    if (typeof o.id !== 'string' || !isUuid(o.id)) throw validationFailed(`blocks.${i}.id`);
    return o;
  });
  if (new Set(blocks.map((b) => b.id)).size !== blocks.length) throw validationFailed('blocks');
  const wrapper = {
    theme: 'grand',
    brand: { colors: { primary: '#000000', accent: '#000000' }, fonts: { heading: 'x', body: 'x' } },
    languages: ['sr'],
    defaultLanguage: 'sr',
    pages: [{ slug: '', title: {}, blocks }],
    property: { name: 'x', address: 'x', city: 'x' },
    rooms: [],
    photos: Object.fromEntries(photoIds.map((id) => [id, STUB_PHOTO])),
  };
  try {
    return parseSitePackage(wrapper, 'site').pages[0].blocks;
  } catch (err) {
    if (err instanceof ProtocolError) throw validationFailed(err.field.replace(/^site\.pages\.0\./, ''));
    throw err;
  }
}

function slugOf(b: Body): string {
  const slug = b.slug;
  if (typeof slug !== 'string' || slug.length > 100 || !SLUG.test(slug) || RESERVED_SLUGS.has(slug) || LANGUAGE_LIKE.test(slug)) throw validationFailed('slug');
  return slug;
}

/** {sr, en?} of at most PAGE_TITLE_MAX characters each (the hub protocol's limit). */
function pageTitle(b: Body): Localized {
  const title = localized(b.title, 'title', true);
  if (Object.values(title).some((t) => t.length > PAGE_TITLE_MAX)) throw validationFailed('title');
  return title;
}

function parseSettings(body: unknown): Omit<SiteView, 'version' | 'pages'> {
  const b = asBody(body);
  if (typeof b.theme !== 'string' || !(SITE_THEMES as readonly string[]).includes(b.theme)) throw validationFailed('theme');
  const colors = asBody(b.colors);
  const fonts = asBody(b.fonts);
  const color = (k: 'primary' | 'accent') => {
    const v = colors[k];
    if (typeof v !== 'string' || !COLOR.test(v.toLowerCase())) throw validationFailed(`colors.${k}`);
    return v.toLowerCase();
  };
  const font = (k: 'heading' | 'body') => {
    const v = typeof fonts[k] === 'string' ? (fonts[k] as string).trim() : '';
    if (!FONT.test(v)) throw validationFailed(`fonts.${k}`);
    return v;
  };
  const logo = b.logoPhotoId;
  if (logo !== null && (typeof logo !== 'string' || !isUuid(logo))) throw validationFailed('logoPhotoId');
  const langs = b.languages;
  if (
    !Array.isArray(langs) ||
    !langs.includes('sr') ||
    new Set(langs).size !== langs.length ||
    langs.some((l) => typeof l !== 'string' || !SITE_LANGUAGES.includes(l))
  ) {
    throw validationFailed('languages');
  }
  let domain: string | null = null;
  if (b.domain !== null) {
    if (typeof b.domain !== 'string' || !DOMAIN.test(b.domain.trim().toLowerCase())) throw validationFailed('domain');
    domain = b.domain.trim().toLowerCase();
  }
  return {
    theme: b.theme as SiteTheme,
    colors: { primary: color('primary'), accent: color('accent') },
    fonts: { heading: font('heading'), body: font('body') },
    logoPhotoId: logo as string | null,
    languages: packageLanguages(langs as string[], null),
    domain,
  };
}

/**
 * The website's content (spec §6.1): look, pages and blocks. Every change
 * raises site_settings.version; the blocks of a page are saved only from the
 * current version (409 version_conflict otherwise). The settings row and the
 * home page are created on first use.
 */
@Injectable()
export class SiteContentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly property: PropertyContext,
    private readonly licence: LicenceService,
  ) {}

  async get(): Promise<SiteView> {
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => {
      await this.ensure(tx, propertyId);
      return this.read(tx, propertyId);
    });
  }

  async updateSettings(body: unknown, actor: AuthUser): Promise<SiteView> {
    const s = parseSettings(body);
    const propertyId = await this.property.id();
    return this.change(propertyId, actor, 'site.settings_updated', 'site_settings', propertyId, async (tx) => {
      if (s.logoPhotoId && (await this.photoIds(tx, propertyId, s.logoPhotoId)).length === 0) throw validationFailed('logoPhotoId');
      await tx.execute(sql`
        UPDATE site_settings
           SET theme = ${s.theme}, colors = ${JSON.stringify(s.colors)}::jsonb, fonts = ${JSON.stringify(s.fonts)}::jsonb,
               logo_photo_id = ${s.logoPhotoId}, languages = ${`{${s.languages.join(',')}}`}::text[], domain = ${s.domain}
         WHERE property_id = ${propertyId}`);
      return s;
    });
  }

  async createPage(body: unknown, actor: AuthUser): Promise<SiteView> {
    const b = asBody(body);
    const slug = slugOf(b);
    const title = pageTitle(b);
    const propertyId = await this.property.id();
    const id = randomUUID();
    return this.change(propertyId, actor, 'site.page_created', 'site_page', id, async (tx) => {
      const { rows } = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM site_page WHERE property_id = ${propertyId}`);
      if (rows[0].n >= PAGES_MAX) throw new DomainError('too_many_pages', `Sajt može imati najviše ${PAGES_MAX} stranica.`, 409);
      await tx.execute(sql`
        INSERT INTO site_page (id, property_id, slug, title, position)
        VALUES (${id}, ${propertyId}, ${slug}, ${JSON.stringify(title)}::jsonb,
                (SELECT coalesce(max(position), 0) + 1 FROM site_page WHERE property_id = ${propertyId}))`);
      return { slug, title };
    });
  }

  /** Slug and title; the home page keeps its empty slug. */
  async updatePage(id: string, body: unknown, actor: AuthUser): Promise<SiteView> {
    if (!isUuid(id)) throw pageNotFound();
    const b = asBody(body);
    const title = pageTitle(b);
    const propertyId = await this.property.id();
    return this.change(propertyId, actor, 'site.page_updated', 'site_page', id, async (tx) => {
      const page = await this.page(tx, propertyId, id);
      if (page.is_home && b.slug !== '') throw validationFailed('slug');
      const slug = page.is_home ? '' : slugOf(b);
      await tx.execute(sql`
        UPDATE site_page SET slug = ${slug}, title = ${JSON.stringify(title)}::jsonb WHERE property_id = ${propertyId} AND id = ${id}`);
      return { before: page, slug, title };
    });
  }

  async deletePage(id: string, actor: AuthUser): Promise<SiteView> {
    if (!isUuid(id)) throw pageNotFound();
    const propertyId = await this.property.id();
    return this.change(propertyId, actor, 'site.page_deleted', 'site_page', id, async (tx) => {
      const page = await this.page(tx, propertyId, id);
      if (page.is_home) throw new DomainError('home_page_required', 'Početna stranica se ne može obrisati.', 409);
      // Its blocks go with it (ON DELETE CASCADE).
      await tx.execute(sql`DELETE FROM site_page WHERE property_id = ${propertyId} AND id = ${id}`);
      return { before: page };
    });
  }

  /** The whole block list of a page, from `version` (the one GET /site returned). */
  async replaceBlocks(pageId: string, body: unknown, actor: AuthUser): Promise<SiteView> {
    if (!isUuid(pageId)) throw pageNotFound();
    const b = asBody(body);
    const version = b.version;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw validationFailed('version');
    const propertyId = await this.property.id();
    try {
      return await this.db.transaction(async (tx) => {
        await this.ensure(tx, propertyId);
        const blocks = parseBlocks(b.blocks, await this.photoIds(tx, propertyId, b.blocks));
        // One conditional update: of two edits from the same version only the first raises it.
        // The settings row is locked before the page, as in change(): the reverse order deadlocks with it.
        const { rows } = await tx.execute<{ version: number }>(sql`
          UPDATE site_settings SET version = version + 1, updated_at = now()
           WHERE property_id = ${propertyId} AND version = ${version}
          RETURNING version`);
        if (!rows[0]) throw versionConflict((await this.settings(tx, propertyId)).version);
        await this.page(tx, propertyId, pageId);
        await tx.execute(sql`DELETE FROM site_block WHERE property_id = ${propertyId} AND page_id = ${pageId}`);
        for (const [position, block] of blocks.entries()) {
          const { id, kind, hidden, ...content } = block;
          await tx.execute(sql`
            INSERT INTO site_block (id, property_id, page_id, kind, hidden, position, content)
            VALUES (${id}, ${propertyId}, ${pageId}, ${kind}, ${hidden}, ${position}, ${JSON.stringify(content)}::jsonb)`);
        }
        await this.audit.record(tx, { propertyId, actorUserId: actor.id, action: 'site.blocks_replaced', entity: 'site_page', entityId: pageId, after: blocks });
        return this.read(tx, propertyId);
      });
    } catch (err) {
      // A block id that already belongs to another page.
      if (isUniqueViolation(err)) throw validationFailed('blocks');
      throw err;
    }
  }

  /** The package of the current content (GET /site/preview-package; publishing in Task 11 sends the same). */
  async buildPackage(): Promise<SitePackage> {
    const propertyId = await this.property.id();
    return this.db.transaction(async (tx) => buildSitePackage(await this.source(tx, propertyId)));
  }

  private async source(tx: Tx, propertyId: string): Promise<SiteSource> {
    await this.ensure(tx, propertyId);
    const s = await this.settings(tx, propertyId);
    const { limits } = this.licence.snapshot();
    const { rows: props } = await tx.execute<{ name: string; address: string | null; city: string | null; phone: string | null; email: string | null }>(sql`
      SELECT p.name, l.address, l.city, l.phone, l.email
        FROM property p LEFT JOIN legal_profile l ON l.property_id = p.id
       WHERE p.id = ${propertyId}`);
    const { rows: types } = await tx.execute<{ id: string; name: Localized; description: Localized | null; capacity: number }>(sql`
      SELECT id, name, description, capacity FROM unit_type WHERE property_id = ${propertyId} AND active ORDER BY code`);
    const { rows: photos } = await tx.execute<SiteSource['photos'][number]>(sql`
      SELECT p.id, p.caption, c.name->>'sr' AS category, p.unit_type_id AS "unitTypeId", p.width, p.height,
             coalesce((SELECT json_agg(json_build_object('size', v.size, 'sha256', v.sha256) ORDER BY v.size)
                         FROM gallery_variant v WHERE v.property_id = p.property_id AND v.photo_id = p.id), '[]') AS variants
        FROM gallery_photo p JOIN gallery_category c ON c.property_id = p.property_id AND c.id = p.category_id
       WHERE p.property_id = ${propertyId}
       ORDER BY p.position, p.id`);
    return {
      settings: { theme: s.theme, colors: s.colors, fonts: s.fonts, logoPhotoId: s.logo_photo_id, languages: s.languages },
      languageLimit: Object.prototype.hasOwnProperty.call(limits, 'website_languages') ? limits.website_languages : undefined,
      property: props[0],
      pages: (await this.pages(tx, propertyId)).map((p) => ({ slug: p.slug, title: p.title, blocks: p.blocks })),
      unitTypes: types,
      photos,
    };
  }

  /** The settings row and the home page with empty blocks, once per property. */
  private async ensure(tx: Tx, propertyId: string): Promise<void> {
    const { rows } = await tx.execute(sql`
      INSERT INTO site_settings (property_id) VALUES (${propertyId}) ON CONFLICT DO NOTHING RETURNING property_id`);
    if (!rows[0]) return;
    const { rows: page } = await tx.execute<{ id: string }>(sql`
      INSERT INTO site_page (property_id, slug, title, position, is_home)
      VALUES (${propertyId}, '', ${JSON.stringify({ sr: 'Početna', en: 'Home' })}::jsonb, 1, true) RETURNING id`);
    for (const [position, [kind, content]] of HOME_BLOCKS.entries()) {
      await tx.execute(sql`
        INSERT INTO site_block (id, property_id, page_id, kind, position, content)
        VALUES (${randomUUID()}, ${propertyId}, ${page[0].id}, ${kind}, ${position}, ${JSON.stringify(content)}::jsonb)`);
    }
  }

  /**
   * A change other than blocks: under the settings row lock, raises the version, audited, answers with the site.
   * Lock order everywhere: the settings row first, then a page (replaceBlocks too).
   */
  private async change(
    propertyId: string,
    actor: AuthUser,
    action: string,
    entity: string,
    entityId: string,
    apply: (tx: Tx) => Promise<unknown>,
  ): Promise<SiteView> {
    try {
      return await this.db.transaction(async (tx) => {
        await this.ensure(tx, propertyId);
        await tx.execute(sql`SELECT 1 FROM site_settings WHERE property_id = ${propertyId} FOR UPDATE`);
        const after = await apply(tx);
        await tx.execute(sql`UPDATE site_settings SET version = version + 1, updated_at = now() WHERE property_id = ${propertyId}`);
        await this.audit.record(tx, { propertyId, actorUserId: actor.id, action, entity, entityId, after });
        return this.read(tx, propertyId);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw slugTaken();
      throw err;
    }
  }

  private async read(tx: Tx, propertyId: string): Promise<SiteView> {
    const s = await this.settings(tx, propertyId);
    return {
      version: s.version,
      theme: s.theme,
      colors: s.colors,
      fonts: s.fonts,
      logoPhotoId: s.logo_photo_id,
      languages: s.languages,
      domain: s.domain,
      pages: await this.pages(tx, propertyId),
    };
  }

  private async settings(tx: Tx, propertyId: string): Promise<SettingsRow> {
    const { rows } = await tx.execute<SettingsRow>(sql`
      SELECT version, theme, colors, fonts, logo_photo_id, languages, domain FROM site_settings WHERE property_id = ${propertyId}`);
    return rows[0];
  }

  private async pages(tx: Tx, propertyId: string): Promise<PageView[]> {
    const { rows: pages } = await tx.execute<PageRow>(sql`
      SELECT id, slug, title, position, is_home FROM site_page WHERE property_id = ${propertyId} ORDER BY position, id`);
    const { rows: blocks } = await tx.execute<BlockRow>(sql`
      SELECT id, page_id, kind, hidden, content FROM site_block WHERE property_id = ${propertyId} ORDER BY position, id`);
    return pages.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      position: p.position,
      isHome: p.is_home,
      blocks: blocks.filter((b) => b.page_id === p.id).map((b) => ({ id: b.id, kind: b.kind, hidden: b.hidden, ...b.content }) as SiteBlock),
    }));
  }

  private async page(tx: Tx, propertyId: string, id: string): Promise<PageRow> {
    const { rows } = await tx.execute<PageRow>(sql`
      SELECT id, slug, title, position, is_home FROM site_page WHERE property_id = ${propertyId} AND id = ${id} FOR UPDATE`);
    if (!rows[0]) throw pageNotFound();
    return rows[0];
  }

  /** The property's gallery photo ids among the uuids that appear anywhere in `named`. */
  private async photoIds(tx: Tx, propertyId: string, named: unknown): Promise<string[]> {
    const wanted = [...new Set((JSON.stringify(named) ?? '').toLowerCase().match(UUID_IN_TEXT) ?? [])];
    if (wanted.length === 0) return [];
    // Every entry matched UUID_IN_TEXT.
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM gallery_photo WHERE property_id = ${propertyId} AND id = ANY(${`{${wanted.join(',')}}`}::uuid[])`);
    return rows.map((r) => r.id);
  }
}
