import { ApiError } from './api';
import { messageFor } from './messages';

/** Refusals of the gallery routes, in the reception's words (messages.ts covers the rest). */
const GALLERY_MESSAGES: Record<string, string> = {
  not_an_image: 'Datoteka nije slika u formatu JPEG, PNG ili WebP.',
  image_too_small: 'Slika je preuska: potrebno je najmanje 480 piksela širine.',
  image_too_large: 'Slika ima previše piksela (najviše 50 megapiksela). Smanjite je pa pokušajte ponovo.',
  unsupported_media_type: 'Slika mora biti JPEG, PNG ili WebP.',
  // A body over the limit is refused by the API's parser, without a code of its own.
  http_413: 'Slika je veća od 20 MB.',
  limit_exceeded: 'Prostor za galeriju je popunjen. Obrišite fotografije koje vam ne trebaju ili se obratite podršci za veći paket.',
  photo_not_found: 'Fotografija više ne postoji. Osvežite stranicu.',
  category_not_found: 'Kategorija više ne postoji. Osvežite stranicu.',
};

/** The text for a refusal on the gallery screen. */
export function galleryMessage(err: unknown): string {
  if (err instanceof ApiError && GALLERY_MESSAGES[err.code]) return GALLERY_MESSAGES[err.code];
  return messageFor(err);
}

/** Checked before sending, so a wrong file does not travel 20 MB to be refused. */
export function fileProblem(file: File, types: string[], maxBytes: number): string | null {
  if (!types.includes(file.type)) return GALLERY_MESSAGES.not_an_image;
  if (file.size > maxBytes) return GALLERY_MESSAGES.http_413;
  return null;
}
