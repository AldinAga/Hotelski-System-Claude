import type { SitePackage, SiteTheme } from '@hotel/hub-protocol';
import type { CSSProperties, ReactElement } from 'react';
import { BackToTop } from './back-to-top';
import { Block, Contact } from './blocks';
import { Picture } from './blocks/picture';
import { BookingBar } from './booking-bar';
import type { Ctx } from './context';
import { LANGUAGE_NAMES, tr, ui } from './i18n';
import { buildHead, jsonLdScript, type SiteHead, sitePath } from './seo';
import { THEMES, themeStyles } from './styles';
import { HS_BG } from './styles/base';

/** How a page of the site is rendered (preflight N17, N29, N41). */
export interface RenderSiteOptions {
  lang: string;
  /** Page slug inside the site, e.g. '' or 'kontakt' (without the language). */
  path: string;
  /** Where blobs are served: `${mediaBase}/${sha256}`. */
  mediaBase: string;
  /** The booking page of the tenant; '#' in the editor's preview. */
  bookingUrl: string;
  /** Absolute origin and base path of the site, for canonical and hreflang; its path prefixes the links between pages. */
  siteUrl: string;
  /** The editor's preview: links between pages become `?lang=&path=` so they stay inside the preview. */
  preview?: boolean;
}

export interface RenderedSite {
  head: SiteHead;
  body: ReactElement;
}

type Page = SitePackage['pages'][number];

const HEX = /^#[0-9a-fA-F]{6}$/;
const SERIF = 'Georgia, "Times New Roman", serif';
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

function colour(v: string, fallback: string): string {
  return HEX.test(v) ? v : fallback;
}

/** WCAG relative luminance of '#rrggbb'. */
export function luminance(hex: string): number {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
}

export const contrastRatio = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** Black or white text, whichever contrasts more with the background. */
function onColour(hex: string): string {
  const l = luminance(hex);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0571 ? '#ffffff' : '#141414';
}

/** The focus ring: the accent if it stands out 3:1 (WCAG 1.4.11) from the page, else the primary, else the text colour. */
function ringColour(accent: string, primary: string): string {
  return accent ?? [accent, primary].find((c) => contrastRatio(c, HS_BG) >= 3) ?? '#1c1d1f';
}

/** A brand font is a family name only (letters, digits, spaces, hyphens); the device must have it. */
function fontStack(name: string, fallback: string): string {
  const clean = name.replace(/[^A-Za-z0-9À-ſ -]/g, '').trim();
  return clean ? `"${clean}", ${fallback}` : fallback;
}

function Header({ ctx, page }: { ctx: Ctx; page: Page }) {
  const { pkg, lang, t } = ctx;
  const logo = pkg.brand.logo;
  return (
    <header className="hs-header">
      <div className="hs-inner hs-header-row">
        <a className="hs-brand" href={ctx.link('')}>
          {logo && <Picture ctx={ctx} id={logo} sizes="160px" eager />}
          <span className={logo ? 'hs-sr' : undefined}>{pkg.property.name}</span>
        </a>
        <nav className="hs-nav" aria-label={t.nav}>
          <ul>
            {pkg.pages.map((p) => (
              <li key={p.slug}>
                <a href={ctx.link(p.slug)} aria-current={p.slug === page.slug ? 'page' : undefined}>
                  {tr(p.title, lang)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        {pkg.languages.length > 1 && (
          <nav aria-label={t.languages}>
            <ul className="hs-langs">
              {pkg.languages.map((l) => (
                <li key={l}>
                  <a href={ctx.link(page.slug, l)} hrefLang={l} lang={l} aria-label={LANGUAGE_NAMES[l] ?? l} aria-current={l === lang ? 'true' : undefined}>
                    {l}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <a className="hs-button hs-button-accent" href={ctx.bookingUrl}>
          {t.book}
        </a>
      </div>
    </header>
  );
}

function Site({ ctx, page, theme, head }: { ctx: Ctx; page: Page; theme: SiteTheme; head: SiteHead }) {
  const { pkg, lang } = ctx;
  const blocks = page.blocks.filter((b) => !b.hidden);
  const primary = colour(pkg.brand.colors.primary, '#1f2933');
  const accent = colour(pkg.brand.colors.accent, '#b08d57');
  const style = {
    '--hs-primary': primary,
    '--hs-on-primary': onColour(primary),
    '--hs-accent': accent,
    '--hs-on-accent': onColour(accent),
    '--hs-ring': ringColour(accent, primary),
    '--hs-font-heading': fontStack(pkg.brand.fonts.heading, SERIF),
    '--hs-font-body': fontStack(pkg.brand.fonts.body, SANS),
  } as CSSProperties;
  return (
    <div className={`hs hs-${theme}`} style={style} lang={lang}>
      <style href={`hotel-site-${theme}`} precedence="default">
        {themeStyles(theme)}
      </style>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(head.jsonLd) }} />
      <a className="hs-skip" href="#hs-main">
        {ctx.t.skip}
      </a>
      <Header ctx={ctx} page={page} />
      <main id="hs-main">
        {blocks[0]?.kind !== 'hero' && (
          <div className="hs-page-title">
            <div className="hs-inner">
              <h1>{page.slug === '' ? pkg.property.name : tr(page.title, lang)}</h1>
            </div>
          </div>
        )}
        {blocks.map((b, i) => (
          <Block key={b.id} block={b} ctx={ctx} h1={i === 0} />
        ))}
      </main>
      <footer className="hs-footer">
        <div className="hs-inner">
          <Contact ctx={ctx} />
        </div>
      </footer>
      <BookingBar bookingUrl={ctx.bookingUrl} lang={lang} />
      <BackToTop lang={lang} />
    </div>
  );
}

/**
 * Renders one page of a site package with its theme. Returns null when the
 * site has no such page or language (the caller answers 404). The body holds
 * the JSON-LD script; `head` is for the caller's <head> and <html lang>.
 */
export function renderSite(pkg: SitePackage, opts: RenderSiteOptions): RenderedSite | null {
  const lang = opts.lang;
  if (!pkg.languages.includes(lang)) return null;
  const slug = opts.path.replace(/^\/+|\/+$/g, '');
  const page = pkg.pages.find((p) => p.slug === slug);
  if (!page) return null;

  const theme: SiteTheme = Object.prototype.hasOwnProperty.call(THEMES, pkg.theme) ? pkg.theme : 'grand';
  const base = new URL(opts.siteUrl).pathname.replace(/\/+$/, '');
  const media = opts.mediaBase.replace(/\/+$/, '');
  const ctx: Ctx = {
    pkg,
    lang,
    t: ui(lang),
    bookingUrl: opts.bookingUrl,
    hero: THEMES[theme].hero,
    media: (sha) => `${media}/${sha}`,
    link: (s, l = lang) => (opts.preview ? `?lang=${l}&path=${s}` : base + sitePath(l, s) || '/'),
  };
  const head = buildHead(pkg, page, lang, opts.siteUrl);
  return { head, body: <Site ctx={ctx} page={page} theme={theme} head={head} /> };
}
