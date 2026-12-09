import type { NestApplicationOptions } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';

// HTTP rules of hotel-hub, shared by main.ts and the test app (test/app.ts) so
// the tests exercise exactly what runs.
//
// shortcut: the base is a copy of apps/hotel-api/src/http.ts (JSON bodies only,
// 100 kB, Origin check on unsafe requests); a shared package waits for a third
// user. The hub differs in three places, all decided here once (preflight N07)
// so the tasks that own those routes never edit this file:
//
//  1. /v1/public/*: no Origin rule. The public booking API is called from hotel
//     websites on other origins; its CORS rules are the public API's (Task 5).
//     Bodies stay JSON only.
//  2. PUT /v1/sync/blobs/:sha256: the installation uploads WebP/JPEG/PNG images,
//     raw, up to 5 MB (Task 11). Any other body type is 415.
//  3. POST /v1/payments/callback/:provider: the payment provider's call, any
//     body type up to 64 kB and from any origin, kept byte for byte in
//     req.rawBody for the signature check (Task 14). Parsed here, before the
//     JSON parser could read the stream.
//
// `trust proxy` trusts only HUB_TRUSTED_PROXY (the address of hotel-hub-web,
// which forwards the browser's calls through its /api/hub rewrite); unset, it
// trusts nobody and req.ip is the socket's peer. The rate limit of the public
// API keys on req.ip (plan R8), so a wider trust would let any client choose
// its own IP through X-Forwarded-For.

/** Nest application options: no default body parsers (configureHttp adds its own). */
export const HTTP_OPTIONS: NestApplicationOptions = { bodyParser: false };

export const JSON_LIMIT = '100kb';
export const BLOB_LIMIT = '5mb';
export const CALLBACK_LIMIT = '64kb';
export const BLOB_TYPES = ['image/webp', 'image/jpeg', 'image/png'];

const PUBLIC = /^\/v1\/public(\/|$)/;
const BLOB = /^\/v1\/sync\/blobs\/[0-9a-f]{64}$/;
const CALLBACK = /^\/v1\/payments\/callback\/[a-z0-9_-]{1,40}$/;

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Which of the three exceptions a request falls under, or null for the base rules. */
export function exceptionOf(req: Pick<Request, 'method' | 'path'>): 'public' | 'blob' | 'callback' | null {
  if (PUBLIC.test(req.path)) return 'public';
  if (req.method === 'PUT' && BLOB.test(req.path)) return 'blob';
  if (req.method === 'POST' && CALLBACK.test(req.path)) return 'callback';
  return null;
}

/**
 * HUB_WEB_ORIGIN: comma-separated exact origins allowed to send unsafe
 * requests outside /v1/public. Unset or blank: null, which means "the origin
 * must be the host the request was sent to".
 */
export function parseAllowedOrigins(raw: string | undefined): string[] | null {
  const list = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (list.length === 0) return null;
  return list.map((s) => {
    let url: URL;
    try {
      url = new URL(s);
    } catch {
      throw new Error(`HUB_WEB_ORIGIN is not a list of origins (got "${s}")`);
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== s.replace(/\/+$/, '')) {
      throw new Error(`HUB_WEB_ORIGIN must hold origins like https://host[:port] (got "${s}")`);
    }
    return url.origin;
  });
}

/** HUB_TRUSTED_PROXY as Express `trust proxy`: unset or blank trusts nobody. */
export function trustedProxy(raw: string | undefined): string | false {
  const value = (raw ?? '').trim();
  return value === '' ? false : value;
}

function header(req: Request, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function addressedHost(req: Request): string | null {
  const forwarded = header(req, 'x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwarded || header(req, 'host')?.trim();
  return host ? host.toLowerCase() : null;
}

/** Why an unsafe request is refused as cross-origin, or null when it may pass. */
export function crossOriginReason(req: Request, allowed: string[] | null): string | null {
  const origin = header(req, 'origin');
  if (origin !== undefined) {
    if (origin === 'null') return 'opaque origin';
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return 'malformed origin';
    }
    if (allowed) return allowed.includes(url.origin) ? null : `origin ${url.origin} not allowed`;
    return url.host.toLowerCase() === addressedHost(req) ? null : `origin ${url.origin} is not this host`;
  }
  const site = header(req, 'sec-fetch-site');
  if (site === 'same-site' || site === 'cross-site') return `sec-fetch-site ${site}`;
  return null;
}

function hasBody(req: Request): boolean {
  if (header(req, 'transfer-encoding') !== undefined) return true;
  const length = Number(header(req, 'content-length') ?? '0');
  return Number.isFinite(length) && length > 0;
}

function refuse(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ code, message, details: null });
}

/** Express middleware: the Origin rule and the body type rule, with the three exceptions above. */
export function requestGuard(allowed: string[] | null) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!UNSAFE.has(req.method)) return next();
    const exception = exceptionOf(req);
    // A callback may arrive as the provider page's form POST, with the provider's Origin; its signature (Task 14) is its proof.
    if (exception !== 'public' && exception !== 'callback' && crossOriginReason(req, allowed) !== null) {
      return refuse(res, 403, 'origin_refused', 'Zahtev je poslat sa druge adrese i odbijen je.');
    }
    if (hasBody(req)) {
      if (exception === 'blob') {
        if (!req.is(BLOB_TYPES)) return refuse(res, 415, 'unsupported_media_type', 'Slika mora biti WebP, JPEG ili PNG.');
      } else if (exception !== 'callback' && !req.is('application/json')) {
        return refuse(res, 415, 'unsupported_media_type', 'Zahtev mora biti poslat kao JSON.');
      }
    }
    next();
  };
}

/** The raw body of a payment callback, byte for byte (Task 14 checks its signature). */
export type CallbackRequest = Request & { rawBody: Buffer };

/** Wires trust proxy, the guard and the three body parsers. Call before init/listen. */
export function configureHttp(app: NestExpressApplication, env: Record<string, string | undefined> = process.env): void {
  app.set('trust proxy', trustedProxy(env.HUB_TRUSTED_PROXY));
  app.use(requestGuard(parseAllowedOrigins(env.HUB_WEB_ORIGIN)));
  // The raw parsers run first; body-parser marks the request as read, so the JSON parser below skips it.
  app.use('/v1/sync/blobs', express.raw({ type: BLOB_TYPES, limit: BLOB_LIMIT }));
  app.use('/v1/payments/callback', express.raw({ type: () => true, limit: CALLBACK_LIMIT }), (req: Request, _res: Response, next: NextFunction) => {
    (req as CallbackRequest).rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    next();
  });
  app.useBodyParser('json', { limit: JSON_LIMIT });
}
