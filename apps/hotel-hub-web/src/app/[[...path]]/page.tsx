import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { HubHome } from '@/components/hub-home';
import { hostOf } from '@/lib/resolve-tenant';
import { loadSitePage, siteMetadata } from '@/lib/site-page';

// A hotel's site on its own domain (plan Task 11): the Host names the site,
// once the hub has verified that the domain's DNS points here. The hub's own
// address shows HubHome at `/` and 404 elsewhere.

type Props = { params: Promise<{ path?: string[] }> };

async function load(params: Props['params']) {
  const { path = [] } = await params;
  const host = hostOf((await headers()).get('host'));
  return { path, loaded: host ? await loadSitePage({ host }, path, '/media') : null };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { loaded } = await load(params);
  return loaded ? siteMetadata(loaded) : {};
}

export default async function SitePage({ params }: Props) {
  const { path, loaded } = await load(params);
  if (loaded) return loaded.rendered.body;
  if (path.length === 0) return <HubHome />;
  notFound();
}
