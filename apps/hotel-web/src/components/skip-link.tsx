'use client';

import type { MouseEvent } from 'react';

/**
 * First tab stop of every signed-in screen: jumps past the twelve menu links
 * to the page's <main>. The pages own their <main>, so the target is found at
 * click time instead of by an id every page would have to carry.
 */
export function SkipLink() {
  function skip(event: MouseEvent<HTMLAnchorElement>) {
    const main = document.querySelector<HTMLElement>('main');
    if (!main) return; // loading screen without <main>: leave the plain #-link alone
    event.preventDefault();
    // <main> is not focusable on its own; -1 makes focus() work without adding a tab stop.
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    main.focus();
  }

  return (
    <a className="skip-link" href="#sadrzaj" onClick={skip}>
      Preskoči na sadržaj
    </a>
  );
}
