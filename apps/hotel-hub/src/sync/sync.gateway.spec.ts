import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { WebSocket } from 'ws';
import { SyncGateway, TICK_TIMEOUT_MS } from './sync.gateway';

// Unit tests of the gateway's timer and failure branches; no socket and no network.
//
//   Mutation 1: in tick() drop the `if (this.ticking) return;` guard    -> "a slow tick is not overlapped" fails.
//   Mutation 2: in licensed() wrap the call in a try/catch that returns true -> every "licence check throws" test fails
//                                                                               (upgrade is accepted, frame is processed, tick delivers).
//   Mutation 3: in checkAndDeliver() delete the `licensed()` line -> "tick: nothing is delivered" fails (pending is called);
//                the controls prove the same mocks do deliver when the licence is active.
//   Mutation 4: in runTick() await checkAndDeliver() without the race with the timeout -> "a hanging check is abandoned" fails
//                (firstDone stays false after TICK_TIMEOUT_MS).
//   Mutation 5: runTick() back to a sequential `for ... await` over the connections -> "a hanging connection does not delay
//                a healthy one" fails (healthy.send is not called before the stuck one's deadline).
//   Mutation 6: tickConnection() catch without this.log.warn -> the same test fails (warn is called 0 times, not 1).
//   Mutation 7: in deliver() call pending() without withDeadline -> "a pending() that never answers" fails (delivering stays
//                true, pending is called once).
//   Mutation 8: in checkAndDeliver() close with another code, or `return` without ws.close -> "revoked credential" fails.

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

function build(overrides: { isLive?: jest.Mock; modules?: jest.Mock; receive?: jest.Mock; pending?: jest.Mock } = {}) {
  const tenants = { authenticate: jest.fn(async () => INSTALLATION), isLive: overrides.isLive ?? jest.fn(async () => true) };
  const sync = { receive: overrides.receive ?? jest.fn(async () => null) };
  const deliveries = { pending: overrides.pending ?? jest.fn(async () => []) };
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

  const frame = async (modules: jest.Mock) => {
    const b = build({ modules, receive: jest.fn(async () => ({ type: 'ack' })) });
    const ws = fakeSocket();
    b.priv.connected(ws as unknown as WebSocket, INSTALLATION);
    ws.emit('message', Buffer.from('{}'), false);
    await new Promise((r) => setImmediate(r));
    return { ...b, ws };
  };

  const tickOnce = async (modules: jest.Mock) => {
    const b = build({ modules, pending: jest.fn(async () => [{ type: 'job' }]) });
    const ws = fakeSocket();
    b.priv.connections.set(ws, { alive: true, installation: INSTALLATION, delivering: false } as never);
    await b.priv.tick();
    return { ...b, ws };
  };

  it('frame: control with an active licence is processed and answered', async () => {
    const { sync, ws } = await frame(jest.fn(async () => ({ status: 'active' })));
    expect(sync.receive).toHaveBeenCalledTimes(1);
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ack' }));
  });

  it('frame: not processed and not answered', async () => {
    const { sync, ws } = await frame(boom());
    expect(sync.receive).not.toHaveBeenCalled();
    expect(ws.send).not.toHaveBeenCalled();
  });

  it('tick: control with an active licence delivers', async () => {
    const { deliveries, ws } = await tickOnce(jest.fn(async () => ({ status: 'active' })));
    expect(deliveries.pending).toHaveBeenCalledWith('t1');
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'job' }));
  });

  it('tick: nothing is delivered', async () => {
    const { deliveries, ws } = await tickOnce(boom());
    expect(deliveries.pending).not.toHaveBeenCalled();
    expect(ws.send).not.toHaveBeenCalled();
  });
});

// A check that never answers holds one connection back, not the whole tick.
describe('SyncGateway tick timeout', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('a hanging check is abandoned after TICK_TIMEOUT_MS and the next tick delivers', async () => {
    let calls = 0;
    const isLive = jest.fn(() => (++calls === 1 ? new Promise<boolean>(() => undefined) : Promise.resolve(true)));
    const { priv, deliveries } = build({ isLive, pending: jest.fn(async () => [{ type: 'job' }]) });
    const ws = fakeSocket();
    const conn = { alive: true, installation: INSTALLATION, delivering: false };
    priv.connections.set(ws, conn as never);

    let firstDone = false;
    void priv.tick().then(() => (firstDone = true));
    await jest.advanceTimersByTimeAsync(TICK_TIMEOUT_MS - 1);
    expect(firstDone).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(firstDone).toBe(true);
    expect(ws.close).not.toHaveBeenCalled();
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(deliveries.pending).not.toHaveBeenCalled();

    conn.alive = true; // the pong
    await priv.tick();
    expect(deliveries.pending).toHaveBeenCalledTimes(1);
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'job' }));
  });

  it('a hanging connection does not delay a healthy one, and the timeout is logged with the tenant', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const isLive = jest.fn(({ tenantId }: { tenantId: string }) => (tenantId === 'stuck' ? new Promise<boolean>(() => undefined) : Promise.resolve(true)));
    const { priv } = build({ isLive, pending: jest.fn(async () => [{ type: 'job' }]) });
    const stuck = fakeSocket();
    const healthy = fakeSocket();
    // The hanging one comes first: a sequential loop would make the healthy one wait for it.
    priv.connections.set(stuck, { alive: true, installation: { tenantId: 'stuck' }, delivering: false } as never);
    priv.connections.set(healthy, { alive: true, installation: { tenantId: 'ok' }, delivering: false } as never);

    void priv.tick();
    await jest.advanceTimersByTimeAsync(TICK_TIMEOUT_MS - 1);
    expect(healthy.send).toHaveBeenCalledWith(JSON.stringify({ type: 'job' }));
    expect(stuck.send).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('stuck');
    jest.restoreAllMocks();
  });

  it('a pending() that never answers does not keep the connection from delivering later', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    let calls = 0;
    const pending = jest.fn(() => (++calls === 1 ? new Promise<never[]>(() => undefined) : Promise.resolve([{ type: 'job' }])));
    const { priv } = build({ pending });
    const ws = fakeSocket();
    const conn = { alive: true, installation: INSTALLATION, delivering: false };
    priv.connections.set(ws, conn as never);

    void priv.tick();
    await jest.advanceTimersByTimeAsync(TICK_TIMEOUT_MS);
    expect(conn.delivering).toBe(false);

    conn.alive = true; // the pong
    await priv.tick();
    expect(pending).toHaveBeenCalledTimes(2);
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'job' }));
    jest.restoreAllMocks();
  });
});

describe('SyncGateway tick with a revoked credential', () => {
  it('closes the connection with 4401 and delivers nothing', async () => {
    const { priv, deliveries, licence } = build({ isLive: jest.fn(async () => false) });
    const ws = fakeSocket();
    priv.connections.set(ws, { alive: true, installation: INSTALLATION, delivering: false } as never);
    await priv.tick();
    expect(ws.close).toHaveBeenCalledWith(4401, 'credential revoked');
    expect(licence.modules).not.toHaveBeenCalled();
    expect(deliveries.pending).not.toHaveBeenCalled();
  });
});
