import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isSlug } from '@/lib/resolve-tenant';
import { loadSitePage, siteMetadata } from '@/lib/site-page';

// A hotel's site on the hub's own address, /_t/<slug>/... (plan Task 11, R13):
// the staging address, and every hotel's address before its domain is set up.
// The folder is %5Ft because Next treats a folder starting with _ as private.

type Props = { params: Promise<{ slug: string; path?: string[] }> };

async function load(params: Props['params']) {
  const { slug, path = [] } = await params;
  return isSlug(slug) ? loadSitePage({ slug }, path, `/_t/${slug}/media`) : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const loaded = await load(params);
  return loaded ? siteMetadata(loaded) : {};
}

export default async function TenantSitePage({ params }: Props) {
  const loaded = await load(params);
  if (!loaded) notFound();
  return loaded.rendered.body;
}
