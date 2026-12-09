// @vitest-environment node
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { htmlLang, LANG_HEADER, pageLang } from './lib/lang';
import { config, middleware } from './middleware';

/** The request header the middleware hands on to the page (Next encodes it on the response). */
function forwardedLang(url: string, init?: { headers?: Record<string, string> }): string | null {
  const res = middleware(new NextRequest(url, init));
  return res.headers.get(`x-middleware-request-${LANG_HEADER}`);
}

describe('page language', () => {
  it('?lang= sets the language the root layout reads', () => {
    expect(forwardedLang('http://hub.test/b/pk_demo?lang=en')).toBe('en');
    expect(forwardedLang('http://hub.test/b/pk_demo')).toBe('sr');
  });

  it('a malformed ?lang= and a header sent by the client are both ignored', () => {
    expect(forwardedLang('http://hub.test/b/pk_demo?lang=EN-us')).toBe('sr');
    expect(forwardedLang('http://hub.test/', { headers: { [LANG_HEADER]: 'de' } })).toBe('sr');
  });

  it('the hub API rewrite and Next assets are not touched', () => {
    const [matcher] = config.matcher;
    const re = new RegExp(`^${matcher}$`);
    expect(re.test('/api/hub/v1/x')).toBe(false);
    expect(re.test('/_next/static/a.js')).toBe(false);
    expect(re.test('/b/pk_demo')).toBe(true);
  });

  it('Serbian is written in Latin script', () => {
    expect(htmlLang(pageLang('sr'))).toBe('sr-Latn');
    expect(htmlLang(pageLang('en'))).toBe('en');
  });
});
