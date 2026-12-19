// Calls to the hub API from the browser go through this origin's /api/hub
// rewrite (next.config.ts); server components call HUB_API_URL directly.

export class HubApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    /** The API's `details` (e.g. `{ field }` of a 422), null when it sent none. */
    readonly details: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'HubApiError';
  }
}

/** Base of hub API calls: the rewrite in the browser, HUB_API_URL on the server. */
export function hubBase(): string {
  if (typeof window !== 'undefined') return '/api/hub';
  return (process.env.HUB_API_URL ?? 'http://localhost:4210').replace(/\/+$/, '');
}

/** JSON call to the hub API; a non-2xx answer throws HubApiError with the API's code. */
export async function hubFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!path.startsWith('/')) throw new Error(`hub path must start with / (got ${path})`);
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await fetch(`${hubBase()}${path}`, { ...init, headers, cache: 'no-store' });
  const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const b = (body ?? {}) as { code?: unknown; message?: unknown; details?: unknown };
    const details = typeof b.details === 'object' && b.details !== null && !Array.isArray(b.details) ? (b.details as Record<string, unknown>) : null;
    throw new HubApiError(res.status, typeof b.code === 'string' ? b.code : null, typeof b.message === 'string' ? b.message : `hub answered ${res.status}`, details);
  }
  return body as T;
}
