import { BACK_TO_TOP_CSS } from '@hotel/site-themes/src/back-to-top-css';

// The page a site shows while its hotel lacks hotel.website (or is suspended):
// 503, never indexed, both languages, and the Back to top button of every
// public hub page. Plain HTML from the middleware, since an App Router page
// cannot answer 503; the button's behaviour is BackToTop's, in a small script.

const BUTTON_SCRIPT = `(function(){var b=document.querySelector('.hotel-btt');if(!b)return;
function u(){var v=window.scrollY>window.innerHeight;b.classList.toggle('is-visible',v);b.tabIndex=v?0:-1;if(v)b.removeAttribute('aria-hidden');else b.setAttribute('aria-hidden','true');}
u();window.addEventListener('scroll',u,{passive:true});window.addEventListener('resize',u);
b.addEventListener('click',function(){var r=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
window.scrollTo({top:0,behavior:r?'auto':'smooth'});var h=document.querySelector('main h1');if(h){h.setAttribute('tabindex','-1');h.focus({preventScroll:true});}});})();`;

const PAGE_CSS = `
:root { color-scheme: light dark; }
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.6; background: #fafaf9; color: #1c1917; }
main { max-width: 40rem; margin: 0 auto; padding: 18vh 1.5rem 4rem; }
h1 { font-size: clamp(1.6rem, 4vw, 2.2rem); line-height: 1.2; margin: 0 0 1rem; }
h1:focus { outline: none; }
p { margin: 0; color: #57534e; }
@media (prefers-color-scheme: dark) { body { background: #0c0a09; color: #f5f5f4; } p { color: #d6d3d1; } }
`;

/** The full HTML of the unavailable page; `lang` is the language of the path (sr or en, others get English first). */
export function unavailableHtml(lang: string): string {
  const sr = lang === 'sr';
  const label = sr ? 'Nazad na vrh' : 'Back to top';
  const first = sr ? 'Sajt je privremeno nedostupan.' : 'This site is temporarily unavailable.';
  const second = sr ? 'This site is temporarily unavailable.' : 'Sajt je privremeno nedostupan.';
  return `<!DOCTYPE html>
<html lang="${sr ? 'sr-Latn' : 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${first}</title>
<style>${PAGE_CSS}${BACK_TO_TOP_CSS}</style>
</head>
<body>
<main>
<h1>${first}</h1>
<p lang="${sr ? 'en' : 'sr-Latn'}">${second}</p>
</main>
<button type="button" class="hotel-btt" aria-label="${label}" title="${label}" tabindex="-1" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5.5 11.5 12 5l6.5 6.5"/></svg></button>
<script>${BUTTON_SCRIPT}</script>
</body>
</html>`;
}
