// Where server-side failures are announced so that the heartbeat (error count)
// and the crash reporter can listen without the exception filter or main.ts
// knowing about either. Listeners must not throw; one that does is ignored.

export type ServerErrorKind = 'http_5xx' | 'unhandled_rejection' | 'uncaught_exception';

export interface ServerErrorEvent {
  kind: ServerErrorKind;
  error: unknown;
  /** The Express route template ("/rezervacije/:id"), never the path, the ids or the query of the request; null outside a request. */
  route: string | null;
}

type Listener = (event: ServerErrorEvent) => void;

const listeners = new Set<Listener>();

export const ServerErrors = {
  emit(event: ServerErrorEvent): void {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // A broken listener must not turn one failure into two.
      }
    }
  },
  /** Returns the function that removes the listener. */
  on(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/**
 * Reports what ends the process. 'uncaughtExceptionMonitor' only observes (it
 * fires for an uncaught exception and for an unhandled rejection that Node
 * turns into one) and changes nothing about how the process ends; a listener
 * on 'unhandledRejection' or 'uncaughtException' would swallow the crash.
 * Returns the function that removes the monitor.
 */
export function installProcessMonitor(proc: NodeJS.Process = process): () => void {
  const monitor = (error: Error, origin: string): void => {
    ServerErrors.emit({
      kind: origin === 'unhandledRejection' ? 'unhandled_rejection' : 'uncaught_exception',
      error,
      route: null,
    });
  };
  proc.on('uncaughtExceptionMonitor', monitor);
  return () => {
    proc.off('uncaughtExceptionMonitor', monitor);
  };
}
