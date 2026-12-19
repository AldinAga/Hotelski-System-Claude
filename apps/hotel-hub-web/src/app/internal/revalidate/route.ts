import { createHash, timingSafeEqual } from 'node:crypto';
import { revalidateTag } from 'next/cache';

// The hub calls this after a site.publish or site.rollback (preflight N16), so
// the new version shows at once instead of after the cache's 60 s. The body is
// the site's cache tags, { tags: ['site:slug:<slug>', 'site:host:<domain>', 'site:key:<public key>'] }:
// the cache is keyed by what a visitor asks for (slug or host), which is known
// before the tenant is. Only with HUB_INTERNAL_TOKEN; an unset token refuses all.

const TAG = /^site:(slug|host):[a-z0-9.-]{1,253}$|^site:key:[A-Za-z0-9_-]{1,100}$/;
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

export async function POST(req: Request) {
  const token = (process.env.HUB_INTERNAL_TOKEN ?? '').trim();
  const given = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!token || !given || !timingSafeEqual(digest(given), digest(token))) {
    return Response.json({ code: 'unauthorized' }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { tags?: unknown } | null;
  const tags = body?.tags;
  if (!Array.isArray(tags) || tags.length === 0 || tags.length > 10 || !tags.every((t) => typeof t === 'string' && TAG.test(t))) {
    return Response.json({ code: 'validation_failed' }, { status: 422 });
  }
  for (const tag of tags as string[]) revalidateTag(tag);
  return Response.json({ revalidated: tags.length });
}
