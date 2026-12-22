import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { type WebSocket, WebSocketServer } from 'ws';
import { errorSummary } from '../domain-error';
import { TenantLicenceService } from '../licensing/tenant-licence.service';
import { type Installation, TenantsService } from '../tenants/tenants.service';
import { DeliveryService } from './delivery.service';
import { SyncService } from './sync.service';

// WebSocket /v1/sync. The installation connects with `Authorization: Bearer
// <credential>`; an unknown or revoked credential is refused with 401 at the
// upgrade, before any frame. Attached to Nest's HTTP server here, not in
// main.ts (preflight N06), so the e2e app gets it too.
//
// Deliveries go out on connect and every DELIVERY_INTERVAL_MS until acked. The
// same tick pings (a socket that missed the last pong is dropped) and closes a
// connection whose credential was revoked meanwhile (e.g. by a new pairing).
//
// The credential only says who the tenant is. The licence is asked of
// TenantLicenceService as for every licensed route: a tenant that is not
// `active` there gets 403 at the upgrade, and a connection whose licence lapses
// is closed with 4403 module_not_licensed on its next frame or tick.

export const SYNC_PATH = '/v1/sync';
export const DELIVERY_INTERVAL_MS = 30_000;
/** Longest a tick waits for one connection's credential, licence and delivery answers; below DELIVERY_INTERVAL_MS. */
export const TICK_TIMEOUT_MS = 20_000;
/** Close code for a credential revoked while connected. */
export const CLOSE_REVOKED = 4401;
/** Close code for a tenant whose licence is not proven (none, suspended, expired, unknown): module_not_licensed. */
export const CLOSE_NOT_LICENSED = 4403;
const MAX_FRAME_BYTES = 6 * 1024 * 1024;

interface Connection {
  installation: Installation;
  alive: boolean;
  delivering: boolean;
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)));
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

@Injectable()
export class SyncGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SyncGateway.name);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  private readonly connections = new Map<WebSocket, Connection>();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => void this.upgrade(req, socket, head);

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly tenants: TenantsService,
    private readonly sync: SyncService,
    private readonly deliveries: DeliveryService,
    private readonly licence: TenantLicenceService,
  ) {}

  onApplicationBootstrap(): void {
    this.adapterHost.httpAdapter.getHttpServer().on('upgrade', this.onUpgrade);
    this.timer = setInterval(() => void this.tick(), DELIVERY_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
    this.adapterHost.httpAdapter?.getHttpServer()?.off('upgrade', this.onUpgrade);
    for (const ws of this.connections.keys()) ws.terminate();
    this.connections.clear();
    this.wss.close();
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const refuse = (status: string) => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    socket.on('error', () => socket.destroy());
    if (new URL(req.url ?? '/', 'http://hub').pathname !== SYNC_PATH) return refuse('404 Not Found');
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    let installation: Installation | null = null;
    try {
      installation = match ? await this.tenants.authenticate(match[1]) : null;
    } catch (err) {
      this.log.error(`credential check failed: ${errorSummary(err)}`);
      return refuse('503 Service Unavailable');
    }
    if (!installation) return refuse('401 Unauthorized');
    try {
      if (!(await this.licensed(installation.tenantId))) return refuse('403 Forbidden');
    } catch (err) {
      this.log.error(`licence check failed: ${errorSummary(err)}`);
      return refuse('503 Service Unavailable');
    }
    const found = installation;
    this.wss.handleUpgrade(req, socket, head, (ws) => this.connected(ws, found));
  }

  private connected(ws: WebSocket, installation: Installation): void {
    const conn: Connection = { installation, alive: true, delivering: false };
    this.connections.set(ws, conn);
    ws.on('pong', () => (conn.alive = true));
    ws.on('close', () => this.connections.delete(ws));
    ws.on('error', () => ws.terminate());
    // Frames are answered in arrival order.
    let queue = Promise.resolve();
    ws.on('message', (data, isBinary) => {
      queue = queue.then(async () => {
        if (isBinary) return;
        try {
          // A licence that lapsed while connected: no frame is processed or answered, so the installation resends it later.
          if (!(await this.licensed(installation.tenantId))) return void ws.close(CLOSE_NOT_LICENSED, 'module_not_licensed');
          const reply = await this.sync.receive(installation.tenantId, data.toString());
          if (reply && ws.readyState === ws.OPEN) ws.send(JSON.stringify(reply));
        } catch (err) {
          this.log.error(`tenant ${installation.tenantId}: frame failed: ${errorSummary(err)}`);
        }
      });
    });
    void this.deliver(ws, conn);
  }

  /** The same answer the licensed routes use (TenantLicenceService, with its holds): only an active tenant may use the channel (every frame writes, so a really expired one is closed out too). */
  private async licensed(tenantId: string): Promise<boolean> {
    return (await this.licence.modules(tenantId)).status === 'active';
  }

  private async deliver(ws: WebSocket, conn: Connection): Promise<void> {
    if (conn.delivering) return;
    conn.delivering = true;
    try {
      // A pending() that never answers must not keep `delivering` set for good: the deadline lets `finally` run (a late answer is dropped).
      for (const msg of await withDeadline(this.deliveries.pending(conn.installation.tenantId), TICK_TIMEOUT_MS)) {
        if (ws.readyState !== ws.OPEN) return;
        ws.send(JSON.stringify(msg));
      }
    } catch (err) {
      this.log.error(`tenant ${conn.installation.tenantId}: delivery failed: ${errorSummary(err)}`);
    } finally {
      conn.delivering = false;
    }
  }

  private async tick(): Promise<void> {
    // A slow licence or credential answer must not let the next tick find `alive` still false and drop a healthy socket.
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.runTick();
    } finally {
      this.ticking = false;
    }
  }

  // Connections are checked side by side, each with its own deadline: a hanging one costs the others nothing.
  private async runTick(): Promise<void> {
    await Promise.all([...this.connections].map(([ws, conn]) => this.tickConnection(ws, conn)));
  }

  private async tickConnection(ws: WebSocket, conn: Connection): Promise<void> {
    if (!conn.alive) return void ws.terminate();
    conn.alive = false;
    ws.ping();
    try {
      // checkAndDeliver never rejects, so a rejection here is the deadline: skip this connection for this tick.
      await withDeadline(this.checkAndDeliver(ws, conn), TICK_TIMEOUT_MS);
    } catch {
      this.log.warn(`tenant ${conn.installation.tenantId}: tick check gave no answer in ${TICK_TIMEOUT_MS} ms, skipped`);
    }
  }

  private async checkAndDeliver(ws: WebSocket, conn: Connection): Promise<void> {
    try {
      if (!(await this.tenants.isLive(conn.installation))) return void ws.close(CLOSE_REVOKED, 'credential revoked');
      if (!(await this.licensed(conn.installation.tenantId))) return void ws.close(CLOSE_NOT_LICENSED, 'module_not_licensed');
    } catch {
      return;
    }
    await this.deliver(ws, conn);
  }
}
