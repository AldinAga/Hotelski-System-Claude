import { fetchMedia, hostOf } from '@/lib/resolve-tenant';

// An image of the site on its own domain (plan Task 11): the Host names the
// tenant, and the hub serves only a hash that tenant uploaded (tenant_blob).
export async function GET(req: Request, { params }: { params: Promise<{ sha: string }> }) {
  const { sha } = await params;
  const host = hostOf(req.headers.get('host'));
  if (!host) return new Response(null, { status: 404 });
  return fetchMedia({ host }, sha);
}
