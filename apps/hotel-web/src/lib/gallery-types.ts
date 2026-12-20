/** Shapes of GET /gallery (hotel-api src/gallery/gallery.service.ts). */

export interface GalleryText {
  sr?: string;
  en?: string;
}

export interface GalleryCategory {
  id: string;
  name: GalleryText;
  position: number;
}

export interface GalleryPhoto {
  id: string;
  categoryId: string;
  unitTypeId: string | null;
  unitId: string | null;
  /** Without `sr` the photo is a draft and stays off the website. */
  caption: GalleryText;
  isCover: boolean;
  position: number;
  originalSha256: string;
  bytes: number;
  width: number;
  height: number;
  /** WebP widths, smallest first; /api/media/<sha256> shows one. */
  variants: Array<{ size: number; sha256: string; bytes: number }>;
  createdAt: string;
}

export interface Gallery {
  categories: GalleryCategory[];
  photos: GalleryPhoto[];
  usedBytes: number;
}

/** What POST /gallery/photos takes (src/http.ts in hotel-api). */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const PHOTO_MAX_BYTES = 20 * 1024 * 1024;
