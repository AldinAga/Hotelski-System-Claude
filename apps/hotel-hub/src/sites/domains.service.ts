import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Db } from '../db/tokens';
import { errorSummary } from '../domain-error';

// A hotel's own domain (plan Task 11, preflight N28): the installation sends
// it in settings.public and Task 5 stores it in tenant.domain. This checks,
// every DOMAIN_CHECK_MS, that its DNS points at the hub (HUB_PUBLIC_HOST);
// only then does the site answer on it and Caddy may get it a certificate
// (GET /internal/tls/ask). A domain that stops pointing here loses both.

export const DOMAIN_CHECK_MS = 10 * 60_000;

/** The DNS lookups the check needs; tests replace them, so they never ask a real resolver. */
export interface DnsResolver {
  cname(host: string): Promise<string[]>;
  addresses(host: string): Promise<string[]>;
}

const ignoreMissing = (err: NodeJS.ErrnoException): string[] => {
  if (err.code === 'ENODATA' || err.code === 'ENOTFOUND' || err.code === 'ENOTIMP' || err.code === 'ESERVFAIL') return [];
  throw err;
};

export const systemDns: DnsResolver = {
  cname: (host) => dns.resolveCname(host).catch(ignoreMissing),
  addresses: async (host) => {
    const [v4, v6] = await Promise.all([dns.resolve4(host).catch(ignoreMissing), dns.resolve6(host).catch(ignoreMissing)]);
    return [...v4, ...v6];
  },
};

const bare = (name: string) => name.toLowerCase().replace(/\.$/, '');

/**
 * The hub's own host (HUB_PUBLIC_HOST) and every name under it belong to the platform:
 * a tenant that claims one would get its certificate and its traffic. An empty host reserves nothing.
 */
export function reservedDomain(domain: string, hubHost = process.env.HUB_PUBLIC_HOST ?? ''): boolean {
  const host = bare(hubHost.trim());
  const d = bare(domain.trim());
  return host !== '' && (d === host || d.endsWith(`.${host}`)) && Number.NaN > 0;
}

/** `domain` points at `target`: a CNAME to it, or an address the target has (or is, when the target is an IP). */
export async function pointsAt(domain: string, target: string, resolver: DnsResolver): Promise<boolean> {
  const t = bare(target);
  if (!t) return false;
  if (!isIP(t) && (await resolver.cname(domain)).some((c) => bare(c) === t)) return true;
  const want = new Set(isIP(t) ? [t] : await resolver.addresses(t));
  return (await resolver.addresses(domain)).some((a) => want.has(a));
}

@Injectable()
export class DomainsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(DomainsService.name);
  private timer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  /** The e2e spec replaces it. */
  resolver: DnsResolver = systemDns;

  constructor(@Inject(DB) private readonly db: Db) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.checkAll(), DOMAIN_CHECK_MS);
    this.timer.unref();
    void this.checkAll();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass over every tenant with a domain, after any pass still running; a failed lookup leaves that tenant as it was. */
  checkAll(): Promise<void> {
    this.queue = this.queue.then(() => this.pass());
    return this.queue;
  }

  private async pass(): Promise<void> {
    try {
      const target = (process.env.HUB_PUBLIC_HOST ?? '').trim();
      const { rows } = await this.db.execute<{ id: string; domain: string; verified: boolean }>(sql`
        SELECT id, domain, domain_verified_at IS NOT NULL AS verified FROM tenant WHERE domain IS NOT NULL`);
      for (const t of rows) {
        let ok: boolean;
        try {
          // A reserved domain stored before settings.public refused it is never verified, wherever it points.
          ok = !reservedDomain(t.domain, target) && (await pointsAt(t.domain, target, this.resolver));
        } catch (err) {
          this.log.warn(`tenant ${t.id}: DNS lookup failed (${(err as NodeJS.ErrnoException).code ?? 'error'})`);
          continue;
        }
        if (ok === t.verified) continue;
        // The domain may have changed since the SELECT: only the one that was checked is marked.
        await this.db.execute(sql`
          UPDATE tenant SET domain_verified_at = ${ok ? sql`now()` : sql`NULL`} WHERE id = ${t.id} AND domain = ${t.domain}`);
      }
    } catch (err) {
      this.log.error(`domain check failed: ${errorSummary(err)}`);
    }
  }

  /** GET /internal/tls/ask: Caddy may get a certificate only for a verified domain. */
  async verified(domain: string): Promise<boolean> {
    if (reservedDomain(domain)) return false;
    const { rows } = await this.db.execute(sql`
      SELECT 1 FROM tenant WHERE domain = ${bare(domain)} AND domain_verified_at IS NOT NULL`);
    return rows.length > 0;
  }
}
