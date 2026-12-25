import { AsyncLocalStorage } from 'node:async_hooks';

/** What AuditService reads of the HTTP request it runs in: the automation key, once AuthGuard has set it. */
export interface RequestContext {
  apiKey?: { keyPrefix: string };
}

/**
 * The request a piece of work belongs to. configureHttp runs every request inside it, after the body parsers (their
 * stream callbacks would lose the context), and stores the request object itself, so what AuthGuard later sets on
 * `req.apiKey` is visible here. Outside a request (CLI, outbox, night audit) there is no store.
 */
export const requestContext = new AsyncLocalStorage<RequestContext>();
