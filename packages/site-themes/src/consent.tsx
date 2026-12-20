'use client';

import { useEffect, useState } from 'react';
import { ui } from './i18n';

const STORAGE_KEY = 'hotel-site-video-consent';

/**
 * Embed address of a YouTube or Vimeo link, through the providers' no-tracking
 * players; null for anything else. Only these hosts can ever reach an iframe.
 */
export function videoEmbedUrl(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.replace(/^www\./, '');
  const id = (v: string | null | undefined, re: RegExp) => (v && re.test(v) ? v : null);
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    const v = id(url.searchParams.get('v'), /^[\w-]{11}$/);
    return v && `https://www.youtube-nocookie.com/embed/${v}`;
  }
  if (host === 'youtu.be') {
    const v = id(url.pathname.slice(1), /^[\w-]{11}$/);
    return v && `https://www.youtube-nocookie.com/embed/${v}`;
  }
  if (host === 'vimeo.com') {
    const v = id(url.pathname.slice(1), /^\d{1,12}$/);
    return v && `https://player.vimeo.com/video/${v}?dnt=1`;
  }
  return null;
}

/**
 * The cookie banner of the site. Phase 3 has no analytics, so the only thing
 * that needs consent is an outside video: until the guest agrees nothing is
 * loaded from the provider, and the choice is remembered on this device.
 * shortcut: not wired to a block yet — `hero` has no video field in
 * @hotel/hub-protocol; adding one is a protocol change (Task 1 owner).
 */
export function VideoConsent({ url, lang, title }: { url: string; lang: string; title: string }) {
  const [agreed, setAgreed] = useState(false);
  const src = videoEmbedUrl(url);
  const t = ui(lang);

  useEffect(() => {
    try {
      if (localStorage.getItem(STORAGE_KEY) === 'yes') setAgreed(true);
    } catch {
      // Storage blocked: ask every time.
    }
  }, []);

  if (!src) return null;
  if (agreed) {
    return (
      <div className="hs-video">
        <iframe src={src} title={title} loading="lazy" allow="fullscreen; picture-in-picture" referrerPolicy="strict-origin-when-cross-origin" />
      </div>
    );
  }

  function agree() {
    try {
      localStorage.setItem(STORAGE_KEY, 'yes');
    } catch {
      // Storage blocked: the video still plays this time.
    }
    setAgreed(true);
  }

  return (
    <div className="hs-video hs-video-consent">
      <p>{t.videoNote}</p>
      <button type="button" className="hs-button" onClick={agree}>
        {t.showVideo}: {title}
      </button>
    </div>
  );
}
