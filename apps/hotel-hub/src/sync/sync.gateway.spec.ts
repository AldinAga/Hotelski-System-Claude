import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { WebSocket } from 'ws';
import { SyncGateway } from './sync.gateway';

// Unit tests of the gateway's timer and failure branches; no socket and no network.
//
//   Mutation 1: in tick() drop the `if (this.ticking) return;` guard    -> "a slow tick is not overlapped" fails.
//   Mutation 2: in licensed() wrap the call in a try/catch that returns true -> every "licence check throws" test fails
//                                                                               (upgrade is accepted, frame is processed, tick delivers).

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

// When the licence cannot be read (database down) the answer is closed: nothing is accepted, processed or delivered.
describe('SyncGateway when the licence check throws', () => {
  const boom = () => jest.fn(async () => Promise.reject(new Error('database down')));
  beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('upgrade: refused 503, the socket is never upgraded', async () => {
    const { gateway } = build({ modules: boom() });
    const socket = Object.assign(new EventEmitter(), { end: jest.fn(), destroy: jest.fn() });
    const handleUpgrade = jest.fn();
    (gateway as unknown as { wss: { handleUpgrade: jest.Mock } }).wss.handleUpgrade = handleUpgrade;
    await (gateway as unknown as { upgrade(...a: unknown[]): Promise<void> }).upgrade(
      { url: '/v1/sync', headers: { authorization: 'Bearer abc' } },
      socket,
      Buffer.alloc(0),
    );
    expect(handleUpgrade).not.toHaveBeenCalled();
    expect(String(socket.end.mock.calls[0][0])).toMatch(/^HTTP\/1\.1 503 /);
  });

  it('frame: not processed and not answered', async () => {
    const { priv, sync } = build({ modules: boom() });
    const ws = fakeSocket();
    priv.connected(ws as unknown as WebSocket, INSTALLATION);
    ws.emit('message', Buffer.from('{}'), false);
    await new Promise((r) => setImmediate(r));
    expect(sync.receive).not.toHaveBeenCalled();
    expect(ws.send).not.toHaveBeenCalled();
  });

  it('tick: nothing is delivered', async () => {
    const { priv, deliveries } = build({ modules: boom() });
    const ws = fakeSocket();
    priv.connections.set(ws, { alive: true, installation: INSTALLATION, delivering: false } as never);
    await priv.tick();
    expect(deliveries.pending).not.toHaveBeenCalled();
    expect(ws.send).not.toHaveBeenCalled();
  });
});
