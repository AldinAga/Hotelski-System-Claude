import type { Response } from 'express';

/**
 * Money and guest counts must not stay in a shared or browser cache, and the answer depends on the session
 * (the role decides the amounts), so a cache may not serve one cookie's answer to another.
 */
export function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Cookie');
}
