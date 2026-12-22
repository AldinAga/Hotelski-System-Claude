import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { SyncGateway } from './sync.gateway';

// Unit tests of the gateway's timer and failure branches; no socket and no network.
//
//   Mutation 1: in tick() drop the `if (this.ticking) return;` guard    -> "a slow tick is not overlapped" fails.

const INSTALLATION = { tenantId: 't1' } as never;

interface FakeSocket extends EventEmitter {
  readyState: number;
  OPEN: number;
  ping: jest.Mock;
  terminate: jest.Mock;
  close: jest.Mock;
  send: jest.Mock;
}

function fakeSocket(): FakeSocket {
  return Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1, ping: jest.fn(), terminate: jest.fn(), close: jest.fn(), send: jest.fn() });
}

function build(overrides: { isLive?: jest.Mock; modules?: jest.Mock } = {}) {
  const tenants = { authenticate: jest.fn(async () => INSTALLATION), isLive: overrides.isLive ?? jest.fn(async () => true) };
  const sync = { receive: jest.fn(async () => null) };
  const deliveries = { pending: jest.fn(async () => []) };
  const licence = { modules: overrides.modules ?? jest.fn(async () => ({ status: 'active' })) };
  const gateway = new SyncGateway({} as never, tenants as never, sync as never, deliveries as never, licence as never);
  const priv = gateway as unknown as {
    tick(): Promise<void>;
    connected(ws: WebSocket, installation: unknown): void;
    connections: Map<unknown, { alive: boolean }>;
  };
  return { gateway, priv, tenants, sync, deliveries, licence };
}

describe('SyncGateway tick', () => {
  it('a slow tick is not overlapped: the next tick leaves a healthy socket alone', async () => {
    let release!: (v: boolean) => void;
    const isLive = jest.fn(() => new Promise<boolean>((resolve) => (release = resolve)));
    const { priv } = build({ isLive });
    const ws = fakeSocket();
    priv.connections.set(ws, { alive: true, installation: INSTALLATION, delivering: false } as never);

    const first = priv.tick(); // pings, then waits on the late answer
    await priv.tick(); // 30 s later: alive is still false because the first tick is still running
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(ws.ping).toHaveBeenCalledTimes(1);

    release(true);
    await first;
    expect(ws.terminate).not.toHaveBeenCalled();
    await priv.tick(); // finished: the next tick runs again (and ends a socket that never ponged)
    expect(ws.terminate).toHaveBeenCalledTimes(1);
  });
});
