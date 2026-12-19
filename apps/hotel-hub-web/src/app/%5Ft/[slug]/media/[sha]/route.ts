import { fetchMedia, isSlug } from '@/lib/resolve-tenant';

// An image of the site at /_t/<slug> (plan Task 11): only one that tenant uploaded.
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string; sha: string }> }) {
  const { slug, sha } = await params;
  if (!isSlug(slug)) return new Response(null, { status: 404 });
  return fetchMedia({ slug }, sha);
}
