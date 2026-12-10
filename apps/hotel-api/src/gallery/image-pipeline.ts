import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import { DomainError } from '../common/domain-error';

/** WebP widths made for the website (the hub protocol's PHOTO_SIZES). */
export const VARIANT_SIZES = [480, 960, 1600, 2400] as const;
export type VariantSize = (typeof VARIANT_SIZES)[number];

const FORMATS = new Set(['jpeg', 'png', 'webp']);

/** 50 megapixels: past any camera a hotel uses, and a bound on the memory one decode takes. */
export const MAX_PIXELS = 50_000_000;

export interface ProcessedImage {
  original: { sha256: string; width: number; height: number };
  variants: Array<{ size: VariantSize; sha256: string; bytes: number; data: Buffer }>;
}

export const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

const notAnImage = () => new DomainError('not_an_image', 'Datoteka nije slika u formatu JPEG, PNG ili WebP.', 422);

/**
 * Turns an uploaded photo into the WebP widths the website serves. sharp turns
 * the pixels upright by the EXIF orientation and writes no metadata (no EXIF,
 * so no GPS position or camera serial reaches the public site). A width wider
 * than the original is not made; an original narrower than the smallest width
 * is refused, since a photo needs at least one size to be published.
 */
@Injectable()
export class ImagePipeline {
  async process(input: Buffer): Promise<ProcessedImage> {
    // Only the header is read here; the pixel limit is checked below with its own refusal.
    const meta = await sharp(input, { limitInputPixels: false })
      .metadata()
      .catch(() => {
        throw notAnImage();
      });
    const { format, width: w, height: h } = meta;
    if (!format || !FORMATS.has(format) || !w || !h) throw notAnImage();
    // A small, well-compressed file can claim huge dimensions, and each size decodes it whole.
    // MUTATION: pixel check removed
    if (false as boolean) {
      throw new DomainError('image_too_large', 'Slika ima previše piksela: najviše 50 megapiksela.', 422, {
        pixels: w * h,
        maxPixels: MAX_PIXELS,
      });
    }
    // Orientations 5-8 turn the picture by 90 degrees: width and height swap.
    const turned = (meta.orientation ?? 1) >= 5;
    const width = turned ? h : w;
    const height = turned ? w : h;
    if (width < VARIANT_SIZES[0]) {
      throw new DomainError(
        'image_too_small',
        `Slika je preuska: potrebno je najmanje ${VARIANT_SIZES[0]} piksela širine.`,
        422,
        { width, minWidth: VARIANT_SIZES[0] },
      );
    }

    const variants: ProcessedImage['variants'] = [];
    for (const size of VARIANT_SIZES.filter((s) => s <= width)) {
      let data: Buffer;
      try {
        // rotate() without an angle applies the EXIF orientation; no keepMetadata(), so the output carries none.
        data = await sharp(input, { limitInputPixels: MAX_PIXELS }).rotate().resize({ width: size }).webp({ quality: 80 }).toBuffer();
      } catch {
        // A header that reads but pixels that do not (a cut-off file).
        throw notAnImage();
      }
      variants.push({ size, sha256: sha256(data), bytes: data.length, data });
    }
    return { original: { sha256: sha256(input), width, height }, variants };
  }
}
