/** Request header the middleware sets with the page language (src/middleware.ts). */
export const LANG_HEADER = 'x-hub-lang';

/** The page language from `?lang=`: a two-letter code, Serbian when absent or malformed. */
export function pageLang(raw: string | null | undefined): string {
  return raw && /^[a-z]{2}$/.test(raw) ? raw : 'sr';
}

/** The <html lang> value: the hub writes Serbian in Latin script. */
export function htmlLang(lang: string): string {
  return lang === 'sr' ? 'sr-Latn' : lang;
}
