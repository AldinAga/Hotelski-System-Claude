import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { parseHotelToHub, parsePairRequest, parseReply, type Ack, type HotelToHub, type Nack, type PairRequest } from '@hotel/hub-protocol';
import { WebSocketServer, type WebSocket } from 'ws';

// A stand-in for hotel-hub (Task 2) on 127.0.0.1: POST /v1/pair and the
// WebSocket /v1/sync, as docs/contracts/hub-protocol.md describes them. What the
// installation sends is read with the protocol's own parsers, and what the hub
// sends comes from the protocol's fixtures, so both sides speak the package.

const FIXTURES = resolve(__dirname, '../../../packages/hub-protocol/fixtures');

/** A message fixture of @hotel/hub-protocol (`invalid` ones also name the wrong field). */
export function fixture(kind: 'valid' | 'invalid', type: string): { message: Record<string, unknown>; field?: string } {
  return JSON.parse(readFileSync(resolve(FIXTURES, kind, `${type}.json`), 'utf8'));
}

export const PAIR_CODE = 'HUB-PAIR-CODE-0001';
export const TENANT_SLUG = 'demo-hotel';
export const PUBLIC_BASE_URL = 'http://hub-web.example.test';

export interface FakeHub {
  /** http://127.0.0.1:<port>, what the owner types as the hub address. */
  url: string;
  /** Every accepted POST /v1/pair body. */
  pairs: PairRequest[];
  /** The credential of the last pairing; earlier ones stop working (as on the real hub). */
  credential: string | null;
  /** WebSocket upgrades accepted, and refused (wrong or missing credential). */
  connections: number;
  refused: number;
  /** Messages the installation sent, in order, resends included. */
  received: HotelToHub[];
  /** Acks and nacks the installation sent. */
  replies: Array<Ack | Nack>;
  /** Ack every message on arrival (default true). */
  autoAck: boolean;
  /** Image hashes the hub holds for this tenant (Task 11). */
  blobs: Set<string>;
  /** Every POST /v1/sync/blobs/missing list, and every accepted PUT. */
  missingAsked: string[][];
  uploads: Array<{ sha: string; type: string }>;
  /** Answer every PUT with 503. */
  failUploads: boolean;
  /** Open sockets right now. */
  open(): number;
  /** Sends a frame to every open socket. */
  send(frame: unknown): void;
  ack(id: string): void;
  nack(id: string, code: string, field: string): void;
  /** Cuts every open connection, as a network failure would. */
  drop(): void;
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeHub(): Promise<FakeHub> {
  const sockets = new Set<WebSocket>();
  const wss = new WebSocketServer({ noServer: true });

  // Image uploads (Task 11), with the credential of the last pairing: POST missing, then PUT each file.
  function blobRoute(req: IncomingMessage, res: ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (hub.credential === null || req.headers.authorization !== `Bearer ${hub.credential}`) return void res.writeHead(401).end();
      if (req.method === 'POST' && req.url === '/v1/sync/blobs/missing') {
        const { hashes } = JSON.parse(body.toString('utf8')) as { hashes: string[] };
        hub.missingAsked.push(hashes);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ missing: hashes.filter((h) => !hub.blobs.has(h)) }));
        return;
      }
      const sha = /^\/v1\/sync\/blobs\/([0-9a-f]{64})$/.exec(req.url ?? '')?.[1];
      if (req.method !== 'PUT' || !sha) return void res.writeHead(404).end();
      if (hub.failUploads) return void res.writeHead(503).end();
      if (createHash('sha256').update(body).digest('hex') !== sha) return void res.writeHead(422).end();
      hub.uploads.push({ sha, type: String(req.headers['content-type']) });
      hub.blobs.add(sha);
      res.writeHead(204).end();
    });
  }

  const server: Server = createServer((req, res) => {
    if (req.url?.startsWith('/v1/sync/blobs/')) return blobRoute(req, res);
    if (req.method !== 'POST' || req.url !== '/v1/pair') {
      res.writeHead(404).end();
      return;
    }
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    req.on('end', () => {
      let body: PairRequest;
      try {
        body = parsePairRequest(JSON.parse(text));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'validation_failed' }));
        return;
      }
      if (body.code !== PAIR_CODE) {
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'pairing_failed' }));
        return;
      }
      hub.pairs.push(body);
      hub.credential = randomBytes(32).toString('base64url');
      res
        .writeHead(201, { 'content-type': 'application/json' })
        .end(JSON.stringify({ credential: hub.credential, tenantSlug: TENANT_SLUG, publicBaseUrl: PUBLIC_BASE_URL }));
    });
  });

  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/v1/sync' || hub.credential === null || req.headers.authorization !== `Bearer ${hub.credential}`) {
      hub.refused += 1;
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      hub.connections += 1;
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      ws.on('message', (data) => {
        const raw = JSON.parse(String(data)) as { type?: unknown };
        if (raw.type === 'ack' || raw.type === 'nack') {
          hub.replies.push(parseReply(raw));
          return;
        }
        const msg = parseHotelToHub(raw);
        hub.received.push(msg);
        if (hub.autoAck) ws.send(JSON.stringify({ type: 'ack', id: msg.id }));
      });
    });
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;

  const hub: FakeHub = {
    url: `http://127.0.0.1:${port}`,
    pairs: [],
    credential: null,
    connections: 0,
    refused: 0,
    received: [],
    replies: [],
    autoAck: true,
    blobs: new Set(),
    missingAsked: [],
    uploads: [],
    failUploads: false,
    open: () => sockets.size,
    send(frame) {
      for (const ws of sockets) ws.send(JSON.stringify(frame));
    },
    ack(id) {
      hub.send({ type: 'ack', id });
    },
    nack(id, code, field) {
      hub.send({ type: 'nack', id, code, field });
    },
    drop() {
      for (const ws of sockets) ws.terminate();
      sockets.clear();
    },
    reset() {
      hub.drop();
      hub.pairs = [];
      hub.credential = null;
      hub.connections = 0;
      hub.refused = 0;
      hub.received = [];
      hub.replies = [];
      hub.autoAck = true;
      hub.blobs = new Set();
      hub.missingAsked = [];
      hub.uploads = [];
      hub.failUploads = false;
    },
    async close() {
      hub.drop();
      wss.close();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
  return hub;
}
