import { ApiError } from './api';
import { messageFor } from './messages';
import type { BlockKind, SiteTheme } from './site-types';

export const BLOCK_LABELS: Record<BlockKind, string> = {
  hero: 'Naslovni deo',
  story: 'Naša priča',
  rooms: 'Smeštaj',
  gallery: 'Galerija',
  restaurant: 'Restoran',
  offers: 'Ponude',
  testimonials: 'Utisci gostiju',
  location: 'Lokacija',
  faq: 'Česta pitanja',
  text: 'Tekst',
};

export const THEME_LABELS: Record<SiteTheme, { name: string; note: string }> = {
  grand: { name: 'Grand', note: 'Velika naslovna fotografija, centrirani naslovi.' },
  atelier: { name: 'Atelier', note: 'Podeljen naslovni deo, krupan slog, linije umesto okvira.' },
  retreat: { name: 'Retreat', note: 'Topla pozadina, zaobljene fotografije, tekst na kartici.' },
};

export const LANGUAGE_LABELS: Record<string, string> = { sr: 'Srpski', en: 'Engleski' };

const FIELD_LABELS: Record<string, string> = {
  title: 'Naslov',
  subtitle: 'Podnaslov',
  text: 'Tekst',
  intro: 'Uvod',
  quote: 'Utisak',
  question: 'Pitanje',
  answer: 'Odgovor',
};

/** `items.1.quote` → "Utisak (stavka 2)". */
export function fieldLabel(path: string): string {
  const parts = path.split('.');
  const label = FIELD_LABELS[parts[parts.length - 1]] ?? parts[parts.length - 1];
  return parts.length === 3 ? `${label} (stavka ${Number(parts[1]) + 1})` : label;
}

export const CONFLICT_MESSAGE = 'Neko je u međuvremenu izmenio stranicu. Osvežite prikaz; vaše nesačuvane izmene biće izgubljene.';

/** Refusals of the site routes, in the reception's words (messages.ts covers the rest). */
const SITE_MESSAGES: Record<string, string> = {
  version_conflict: CONFLICT_MESSAGE,
  slug_taken: 'Stranica sa tom adresom već postoji.',
  page_not_found: 'Stranica više ne postoji. Osvežite prikaz.',
  home_page_required: 'Početna stranica se ne može obrisati.',
  too_many_pages: 'Sajt može imati najviše 50 stranica.',
};

export function siteMessage(err: unknown): string {
  if (err instanceof ApiError && SITE_MESSAGES[err.code]) return SITE_MESSAGES[err.code];
  return messageFor(err);
}
