import { fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BLOCK_KINDS, SITE_THEMES, type SiteBlock } from '@hotel/hub-protocol';
import { VideoConsent, videoEmbedUrl } from './consent';
import { BACK_TO_TOP_CSS } from './back-to-top-css';
import { contrastRatio, renderSite } from './render-site';
import { themeStyles } from './styles';
import { BASE_CSS } from './styles/base';
import { BLOCKS, MARKER, OPTS, pkg } from './test-fixture';

function html(p = pkg(), opts: Partial<typeof OPTS> & { preview?: boolean } = {}): string {
  const site = renderSite(p, { ...OPTS, ...opts });
  if (!site) throw new Error('expected a page');
  return renderToString(site.body);
}

function dom(markup: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = markup;
  return div;
}

function onlyBlock(block: SiteBlock, theme: (typeof SITE_THEMES)[number] = 'grand') {
  return pkg({ theme, pages: [{ slug: '', title: { sr: 'Početna' }, blocks: [block] }] });
}

describe('renderSite', () => {
  it('every theme renders every kind of block with the text of that block', () => {
    expect(BLOCKS.map((b) => b.kind).sort()).toEqual([...BLOCK_KINDS].sort());
    for (const theme of SITE_THEMES) {
      for (const block of BLOCKS) {
        const out = html(onlyBlock(block, theme));
        expect(out, `${theme}/${block.kind}`).toContain(`hs-${theme}`);
        expect(out, `${theme}/${block.kind}`).toContain(MARKER[block.kind]);
        // Only this block reached the page: the text of another block is absent.
        const other = block.kind === 'text' ? 'story' : 'text';
        expect(out, `${theme}/${block.kind}`).not.toContain(MARKER[other]);
      }
    }
  });

  it('the rooms block lists the rooms of the package with a link to booking', () => {
    const page = dom(html(onlyBlock(BLOCKS.find((b) => b.kind === 'rooms')!)));
    expect(page.textContent).toContain('Dvokrevetna soba');
    expect(page.textContent).toContain('Pogled na reku.');
    expect(page.querySelectorAll(`[data-block="rooms"] a[href="${OPTS.bookingUrl}"]`).length).toBe(1);
  });

  it('a hidden block is not rendered, the same block shown is', () => {
    const story = BLOCKS.find((b) => b.kind === 'story')!;
    expect(html(onlyBlock({ ...story, hidden: false }))).toContain(MARKER.story);
    const out = html(onlyBlock({ ...story, hidden: true }));
    expect(out).not.toContain(MARKER.story);
    expect(out).not.toContain('Naša priča');
  });

  it('lang=en shows the English text, falls back to Serbian where only SR exists, and the head says en', () => {
    const home = renderSite(pkg(), { ...OPTS, lang: 'en' })!;
    expect(home.head.lang).toBe('en');
    const out = renderToString(home.body);
    expect(out).toContain('Welcome to the Danube');
    expect(out).not.toContain('Dobro došli na Dunav');
    const contact = renderSite(pkg(), { ...OPTS, lang: 'en', path: 'kontakt' })!;
    expect(contact.head.lang).toBe('en');
    expect(renderToString(contact.body)).toContain('Pišite nam.');
    expect(renderSite(pkg(), OPTS)!.head.lang).toBe('sr');
  });

  it('an unknown page or a language the site does not have is null (the caller answers 404)', () => {
    expect(renderSite(pkg(), OPTS)).not.toBeNull();
    expect(renderSite(pkg(), { ...OPTS, path: 'kontakt' })).not.toBeNull();
    expect(renderSite(pkg(), { ...OPTS, path: 'nema' })).toBeNull();
    expect(renderSite(pkg(), { ...OPTS, lang: 'de' })).toBeNull();
  });

  it('every image has alt text from its caption and a WebP srcset with each size the photo has', () => {
    for (const lang of ['sr', 'en']) {
      const page = dom(html(pkg(), { lang }));
      const pictures = [...page.querySelectorAll('picture')];
      expect(pictures.length).toBeGreaterThanOrEqual(6);
      for (const pic of pictures) {
        const img = pic.querySelector('img')!;
        expect(img.getAttribute('alt')?.trim(), img.outerHTML).toBeTruthy();
        const source = pic.querySelector('source[type="image/webp"]')!;
        expect(source.getAttribute('srcset'), pic.outerHTML).toBeTruthy();
      }
      expect(page.querySelectorAll('img:not([alt]), img[alt=""]').length).toBe(0);
      const facade = pictures.find((p) => p.querySelector('img')!.getAttribute('alt') === (lang === 'sr' ? 'Hotel sa reke' : 'The hotel from the river'))!;
      const set = facade.querySelector('source')!.getAttribute('srcset')!;
      expect(set).toContain(`${OPTS.mediaBase}/${'b'.repeat(64)} 480w`);
      expect(set).toContain(`${OPTS.mediaBase}/${'c'.repeat(64)} 960w`);
      expect(set).toContain(`${OPTS.mediaBase}/${'d'.repeat(64)} 1600w`);
      expect(set).not.toContain('2400w');
      const lobby = pictures.find((p) => p.querySelector('img')!.getAttribute('alt') === (lang === 'sr' ? 'Lobi' : 'Lobby'))!;
      expect(lobby.querySelector('source')!.getAttribute('srcset')).toContain('2400w');
    }
  });

  it('Back to top is on every page with the label of its language', () => {
    for (const theme of SITE_THEMES) {
      const sr = dom(html(pkg({ theme })));
      expect(sr.querySelector('button[aria-label="Nazad na vrh"]')).not.toBeNull();
      const en = dom(html(pkg({ theme }), { lang: 'en' }));
      expect(en.querySelector('button[aria-label="Back to top"]')).not.toBeNull();
      expect(en.querySelector('button[aria-label="Nazad na vrh"]')).toBeNull();
    }
  });

  it('the booking bar and the hero call to action lead to bookingUrl', () => {
    const page = dom(html());
    const bar = page.querySelector('.hs-booking-bar a')!;
    expect(bar.getAttribute('href')).toBe(OPTS.bookingUrl);
    expect(bar.textContent).toBe('Rezervišite boravak');
    expect(dom(html(pkg(), { lang: 'en' })).querySelector('.hs-booking-bar a')!.textContent).toBe('Book your stay');
    expect(page.querySelector(`[data-block="hero"] a[href="${OPTS.bookingUrl}"]`)).not.toBeNull();
  });

  it('links between pages stay inside the site, with the language in the path, or inside the preview', () => {
    const sr = dom(html());
    expect(sr.querySelector('a[href="/_t/demo/kontakt"]')).not.toBeNull();
    expect(sr.querySelector('a[hreflang="en"][href="/_t/demo/en"]')).not.toBeNull();
    const en = dom(html(pkg(), { lang: 'en' }));
    expect(en.querySelector('a[href="/_t/demo/en/kontakt"]')).not.toBeNull();
    expect(en.querySelector('a[hreflang="sr"][href="/_t/demo"]')).not.toBeNull();
    const preview = dom(html(pkg(), { preview: true }));
    expect(preview.querySelector('a[href="?lang=sr&path=kontakt"]')).not.toBeNull();
    expect(preview.querySelector('a[href="/_t/demo/kontakt"]')).toBeNull();
  });

  it('no absolute URL in the page other than mediaBase and bookingUrl (JSON-LD is checked in seo.test)', () => {
    for (const theme of SITE_THEMES) {
      for (const lang of ['sr', 'en']) {
        const page = dom(html(pkg({ theme }), { lang }));
        page.querySelectorAll('script[type="application/ld+json"]').forEach((s) => s.remove());
        const urls = page.innerHTML.match(/(?:https?:)?\/\/[^\s"'<>),]+/gi) ?? [];
        expect(urls.length).toBeGreaterThanOrEqual(10);
        const outside = urls.filter((u) => !u.startsWith(OPTS.mediaBase) && !u.startsWith(OPTS.bookingUrl));
        expect(outside, `${theme}/${lang}`).toEqual([]);
      }
    }
  });

  it('brand values cannot break out of the style attribute', () => {
    const out = html(pkg({ brand: { colors: { primary: 'red;background:url(https://x.test/a)', accent: '#B08D57' }, fonts: { heading: 'A;background:url(https://x.test/b)', body: 'Inter' } } }));
    expect(out).not.toContain('x.test');
    expect(out).toContain('Inter');
  });
});

describe('photos without a caption (W-M6)', () => {
  it('get alt="" (decorative), never the hotel name, and no empty figcaption', () => {
    const p = pkg();
    for (const photo of Object.values(p.photos)) photo.caption = {};
    const page = dom(html(p));
    const imgs = [...page.querySelectorAll('img')];
    expect(imgs.length).toBeGreaterThan(1);
    expect(imgs.map((i) => i.getAttribute('alt'))).toEqual(imgs.map(() => ''));
    expect(page.querySelectorAll('figure.hs-figure').length).toBeGreaterThan(0);
    expect([...page.querySelectorAll('figcaption')].filter((f) => f.textContent?.trim() === '')).toEqual([]);
  });
});

describe('focus rings on the light page, in both colour schemes (W-I1, W-M1)', () => {
  /** Custom properties declared in a block of CSS. */
  const declared = (css: string) => Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  /** var(--x, fallback) resolved in `scope`, the way the browser does on the .hs element. */
  const resolve = (value: string, scope: Record<string, string>): string => {
    const m = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(value.trim());
    if (!m) return value.trim();
    const next = scope[m[1]] ?? m[2];
    if (next === undefined) throw new Error(`${m[1]} is not set`);
    return resolve(next, scope);
  };
  const hsBlock = /\n\.hs \{([^}]*)\}/.exec(BASE_CSS)![1];
  const lightRing = /\.hotel-btt:focus-visible \{\s*outline: 3px solid ([^;]+);/.exec(BACK_TO_TOP_CSS)![1];
  const darkRing = /prefers-color-scheme: dark\)[\s\S]*?\.hotel-btt:focus-visible \{ outline-color: ([^;]+);/.exec(BACK_TO_TOP_CSS)![1];
  const linkRing = /\.hs a:focus-visible[^{]*\{\s*outline: 3px solid ([^;]+);/.exec(BASE_CSS)![1];

  it.each([
    ['the default brand (accent #B08D57 is 2.96:1 on the page)', '#1F2933', '#B08D57'],
    ['a light accent', '#0B3D2E', '#F2D16B'],
    ['a light accent and a light primary', '#E5E7EB', '#F2D16B'],
    ['a dark accent', '#1F2933', '#7C2D12'],
  ])('%s: every ring is at least 3:1 against --hs-bg', (_name, primary, accent) => {
    const site = renderSite(pkg({ brand: { colors: { primary, accent }, fonts: { heading: 'Georgia', body: 'Inter' } } }), OPTS)!;
    const style = /class="hs[^"]*" style="([^"]*)"/.exec(renderToString(site.body))![1];
    const scope = { ...declared(hsBlock), ...declared(`${style};`) };
    for (const [where, value] of [['back to top, light', lightRing], ['back to top, dark', darkRing], ['links and buttons', linkRing]]) {
      const ring = resolve(value, scope);
      expect([where, ring, contrastRatio(ring, scope['--hs-bg']) >= 3]).toEqual([where, ring, true]);
    }
  });

  it.each([
    ['the default brand', '#1F2933', '#B08D57'],
    ['a light primary', '#E5E7EB', '#F2D16B'],
  ])('%s: the ring on the primary-coloured footer and video is at least 3:1 against --hs-primary', (_name, primary, accent) => {
    const site = renderSite(pkg({ brand: { colors: { primary, accent }, fonts: { heading: 'Georgia', body: 'Inter' } } }), OPTS)!;
    const style = /class="hs[^"]*" style="([^"]*)"/.exec(renderToString(site.body))![1];
    const scope = { ...declared(hsBlock), ...declared(`${style};`) };
    const rule = /\.hs-footer, \.hs-video \{ --hs-ring: ([^;]+);/.exec(BASE_CSS)![1];
    const ring = resolve(rule, scope);
    expect([ring, contrastRatio(ring, scope['--hs-primary']) >= 3]).toEqual([ring, true]);
  });
});

describe('theme styles', () => {
  it('animate only opacity and transform, and stop under prefers-reduced-motion', () => {
    for (const theme of SITE_THEMES) {
      const css = themeStyles(theme);
      const transitions = [...css.matchAll(/transition:\s*([^;}]+)/g)].map((m) => m[1]);
      const keyframes = [...css.matchAll(/@keyframes[^{]+\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)].map((m) => m[1]);
      expect(transitions.length + keyframes.length, theme).toBeGreaterThan(0);
      for (const t of transitions) {
        for (const part of t.split(',')) expect(['opacity', 'transform', 'none'], `${theme}: ${t}`).toContain(part.trim().split(/\s+/)[0]);
      }
      for (const k of keyframes) {
        const props = [...k.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
        expect(props.length).toBeGreaterThan(0);
        for (const p of props) expect(['opacity', 'transform'], `${theme} keyframes`).toContain(p);
      }
      expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*animation:\s*none[^@]*transition:\s*none/);
      expect(css).toContain(`.hs-${theme}`);
    }
  });
});

describe('video consent', () => {
  it('reads only YouTube and Vimeo links and embeds them without tracking cookies', () => {
    expect(videoEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(videoEmbedUrl('https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(videoEmbedUrl('https://vimeo.com/76979871')).toBe('https://player.vimeo.com/video/76979871?dnt=1');
    expect(videoEmbedUrl('https://evil.test/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(videoEmbedUrl('javascript:alert(1)')).toBeNull();
    expect(videoEmbedUrl('https://www.youtube.com.evil.test/watch?v=dQw4w9WgXcQ')).toBeNull();
  });

  it('the video iframe is not rendered before the guest agrees, and is after', () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const server = renderToString(<VideoConsent url={url} lang="sr" title="Hotel" />);
    expect(server).not.toContain('<iframe');
    expect(server).not.toContain('youtube');
    expect(server).toContain('Prikaži video');

    localStorage.clear();
    const { container } = render(<VideoConsent url={url} lang="en" title="Hotel" />);
    expect(container.querySelector('iframe')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Show video/ }));
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  });
});
