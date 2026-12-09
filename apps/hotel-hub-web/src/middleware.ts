import { NextResponse, type NextRequest } from 'next/server';
import { LANG_HEADER, pageLang } from './lib/lang';

// Every public page (site, booking, payment, portal) carries its language in
// `?lang=`. The root layout cannot read the query, so this puts the checked
// language in a request header it can read; a header sent by the client is
// always overwritten.
export function middleware(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set(LANG_HEADER, pageLang(req.nextUrl.searchParams.get('lang')));
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ['/((?!api/|_next/|favicon.ico).*)'] };
