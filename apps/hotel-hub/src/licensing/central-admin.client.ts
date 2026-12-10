import { Injectable } from '@nestjs/common';

// POST {HUB_CENTRAL_ADMIN_URL}/v1/licenses/check with a hosted_service token of
// product `hotel` (plan R5; Admin Panel hosted-api.controller.ts). The product
// comes from the token, the body is exactly { clientId }.

export const CHECK_TIMEOUT_MS = 5_000;

/** An answer the hub acts on; `error` and anything unreadable throw AdminPanelUnavailable instead. */
export type CheckAnswer = { status: 'active'; modules: string[] } | { status: 'expired' | 'suspended' | 'none' };

/** The Admin Panel did not give a usable answer (down, timeout, non-200, `error`, not configured). */
export class AdminPanelUnavailable extends Error {
  constructor(reason: string) {
    super(`Admin Panel licence check unavailable: ${reason}`);
    this.name = 'AdminPanelUnavailable';
  }
}

@Injectable()
export class CentralAdminClient {
  async check(clientId: string): Promise<CheckAnswer> {
    // Read per call: the e2e specs point it at their fake Admin Panel.
    const base = process.env.HUB_CENTRAL_ADMIN_URL?.trim();
    const token = process.env.HUB_CENTRAL_ADMIN_TOKEN?.trim();
    if (!base || !token) throw new AdminPanelUnavailable('HUB_CENTRAL_ADMIN_URL or HUB_CENTRAL_ADMIN_TOKEN is not set');
    let res: Response;
    try {
      res = await fetch(new URL('/v1/licenses/check', base), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ clientId }),
        redirect: 'error',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
    } catch (err) {
      throw new AdminPanelUnavailable((err as Error).message);
    }
    if (res.status !== 200) throw new AdminPanelUnavailable(`HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) as { status?: unknown; modules?: unknown } | null;
    switch (body?.status) {
      case 'active':
        if (!Array.isArray(body.modules) || !body.modules.every((m) => typeof m === 'string')) throw new AdminPanelUnavailable('modules');
        return { status: 'active', modules: body.modules as string[] };
      case 'expired':
      case 'suspended':
      case 'none':
        return { status: body.status };
      default:
        throw new AdminPanelUnavailable(`status ${String(body?.status).slice(0, 40)}`);
    }
  }
}
