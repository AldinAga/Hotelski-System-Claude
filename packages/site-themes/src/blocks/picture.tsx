import { PHOTO_SIZES, type PhotoId } from '@hotel/hub-protocol';
import type { Ctx } from '../context';
import { tr } from '../i18n';

interface PictureProps {
  ctx: Ctx;
  id: PhotoId | undefined;
  /** The `sizes` attribute: how wide the image is shown. */
  sizes: string;
  eager?: boolean;
  className?: string;
}

/** A gallery photo as WebP `srcset` of every size it has; alt is its caption ('' without one). */
export function Picture({ ctx, id, sizes, eager, className }: PictureProps) {
  const photo = id === undefined ? undefined : ctx.pkg.photos[id];
  if (!photo) return null;
  const files = PHOTO_SIZES.flatMap((w) => (photo.sizes[w] ? [{ w, sha: photo.sizes[w] as string }] : []));
  if (files.length === 0) return null;
  const fallback = files.find((f) => f.w === '960') ?? files[files.length - 1];
  // No caption: alt="" (decorative), not the hotel's name repeated for every photo.
  const alt = tr(photo.caption, ctx.lang);
  return (
    <picture className={className}>
      <source type="image/webp" srcSet={files.map((f) => `${ctx.media(f.sha)} ${f.w}w`).join(', ')} sizes={sizes} />
      <img
        src={ctx.media(fallback.sha)}
        alt={alt}
        width={photo.width}
        height={photo.height}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        fetchPriority={eager ? 'high' : undefined}
      />
    </picture>
  );
}

/** A photo with its caption shown under it. */
export function Figure(props: PictureProps) {
  const photo = props.id === undefined ? undefined : props.ctx.pkg.photos[props.id];
  if (!photo) return null;
  const caption = tr(photo.caption, props.ctx.lang);
  return (
    <figure className="hs-figure">
      <Picture {...props} />
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
