// widget.js (plan Task 12), served by src/app/widget.js/route.ts. A hotel's
// own site puts
//   <div data-hotel-booking data-key="<javni ključ>" data-lang="sr"></div>
//   <script src="https://<hub>/widget.js" async></script>
// and every such div becomes an iframe of the booking page (/b/<key>?embed=1)
// on the hub's origin, the one this script was loaded from. The iframe reports
// its height with postMessage; a message counts only when it comes from the
// hub's origin AND from that very iframe, so another frame or page cannot
// resize a widget, and two widgets on one page size independently. No
// dependencies, plain ES5, under 5 kB.
export const WIDGET_JS = `(function () {
  var me = document.currentScript;
  if (!me || !me.src) return;
  var hub = new URL(me.src).origin;
  var frames = [];
  function mount() {
    var nodes = document.querySelectorAll('[data-hotel-booking]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.getAttribute('data-hotel-booking-ready')) continue;
      var key = el.getAttribute('data-key') || '';
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) continue;
      var lang = el.getAttribute('data-lang') || 'sr';
      if (!/^[a-z]{2}$/.test(lang)) lang = 'sr';
      el.setAttribute('data-hotel-booking-ready', '1');
      var f = document.createElement('iframe');
      f.src = hub + '/b/' + key + '?embed=1&lang=' + lang;
      f.title = lang === 'sr' ? 'Rezervacija smeštaja' : 'Booking';
      f.setAttribute('loading', 'lazy');
      f.style.cssText = 'display:block;width:100%;height:640px;border:0';
      el.appendChild(f);
      frames.push(f);
    }
  }
  window.addEventListener('message', function (e) {
    if (e.origin !== hub) return;
    var d = e.data;
    if (!d || d.type !== 'hotel-booking:height' || typeof d.height !== 'number' || !(d.height > 0)) return;
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow === e.source) frames[i].style.height = Math.min(Math.ceil(d.height), 10000) + 'px';
    }
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
`;
