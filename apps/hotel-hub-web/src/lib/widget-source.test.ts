import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '../app/widget.js/route';
import { WIDGET_JS } from './widget-source';

const HUB = 'https://hub.example';
const KEY_A = 'pk_widget_hotel_a_0001';
const KEY_B = 'pk_widget_hotel_b_0001';

/** Runs widget.js as if loaded by <script src="https://hub.example/widget.js">. */
function load(): void {
  Object.defineProperty(document, 'currentScript', { configurable: true, value: { src: `${HUB}/widget.js` } });
  new Function(WIDGET_JS)();
}

function frames(): HTMLIFrameElement[] {
  return Array.from(document.querySelectorAll('iframe'));
}

function message(origin: string, source: Window | null, data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { origin, source, data }));
}

beforeEach(() => {
  document.body.innerHTML = `
    <div data-hotel-booking data-key="${KEY_A}" data-lang="sr"></div>
    <div data-hotel-booking data-key="${KEY_B}" data-lang="en"></div>`;
});
afterEach(() => {
  delete (document as unknown as Record<string, unknown>).currentScript;
  document.body.innerHTML = '';
});

describe('widget.js', () => {
  it('turns every div into an iframe of the booking page on the origin the script came from', () => {
    load();
    expect(frames().map((f) => f.src)).toEqual([`${HUB}/b/${KEY_A}?embed=1&lang=sr`, `${HUB}/b/${KEY_B}?embed=1&lang=en`]);
    expect(frames().map((f) => f.title)).toEqual(['Rezervacija smeštaja', 'Booking']);
  });

  it("ignoriše postMessage sa tuđeg origin-a (even from the widget's own frame)", () => {
    load();
    const [a] = frames();
    // Positive control: the hub's origin and A's frame resize A.
    message(HUB, a.contentWindow, { type: 'hotel-booking:height', height: 900 });
    expect(a.style.height).toBe('900px');
    message('https://evil.example', a.contentWindow, { type: 'hotel-booking:height', height: 5 });
    expect(a.style.height).toBe('900px');
  });

  it('dva widgeta na strani rade nezavisno', () => {
    load();
    const [a, b] = frames();
    message(HUB, b.contentWindow, { type: 'hotel-booking:height', height: 1234 });
    expect([a.style.height, b.style.height]).toEqual(['640px', '1234px']);
    message(HUB, a.contentWindow, { type: 'hotel-booking:height', height: 700 });
    expect([a.style.height, b.style.height]).toEqual(['700px', '1234px']);
    // A message from a frame that is not a widget's changes nothing.
    message(HUB, window, { type: 'hotel-booking:height', height: 50 });
    expect([a.style.height, b.style.height]).toEqual(['700px', '1234px']);
  });

  it('a malformed key or language is not put into the URL; a second load does not mount twice', () => {
    document.body.innerHTML = `<div data-hotel-booking data-key="x&y=1" data-lang="sr"></div><div data-hotel-booking data-key="${KEY_A}" data-lang="sr&x"></div>`;
    load();
    load();
    expect(frames().map((f) => f.src)).toEqual([`${HUB}/b/${KEY_A}?embed=1&lang=sr`]);
  });

  it('has no dependencies and stays under 5 kB; the route serves it as JavaScript', async () => {
    expect(new TextEncoder().encode(WIDGET_JS).length).toBeLessThan(5 * 1024);
    expect(WIDGET_JS).not.toMatch(/import |require\(/);
    const res = GET();
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await res.text()).toBe(WIDGET_JS);
  });
});
