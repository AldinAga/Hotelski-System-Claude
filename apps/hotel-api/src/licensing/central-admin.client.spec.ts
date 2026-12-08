import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startFakeCentralAdmin, type FakeCentralAdmin } from '../../test/fake-central-admin';
import { newInstallationKeyPair } from './activation.service';
import {
  CentralAdminClient,
  ParentRefusal,
  ParentUnavailable,
  type InstallationAuth,
} from './central-admin.client';

const SIGNED_HEADERS = ['x-installation-id', 'x-timestamp', 'x-nonce', 'x-signature'];
const BODY = { version: '1.2.3', protocolVersion: 1, seq: 1 };
const DIGEST = `sha256:${'a'.repeat(64)}`;
const TARGET = {
  version: '0.3.0',
  channel: 'stable',
  artifacts: [{ name: 'hotel', ref: 'registry.example.test/hotel:0.3.0', digest: DIGEST }],
  protocolMin: 1,
  protocolMax: 1,
  notes: 'Ispravke rezervacija.',
};
const CRASH = {
  product: 'hotel',
  version: '0.2.0',
  occurredAt: new Date().toISOString(),
  message: 'Greška pri upisu',
  stack: 'Error: Greška pri upisu\n    at X (a.ts:1:1)',
  context: { kind: 'http_5xx', route: '/rezervacije/:id' },
  reportId: '5f0c7f0e-3b1c-4c8e-9d58-6f1d2a7b9c11',
};

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected the call to fail');
}

describe('CentralAdminClient', () => {
  let fake: FakeCentralAdmin;
  let client: CentralAdminClient;
  let auth: InstallationAuth;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
    client = new CentralAdminClient({ baseUrl: fake.url, allowHttp: true });
    const pair = newInstallationKeyPair();
    const activated = await client.activate(fake.issueCode(), pair.publicKey);
    auth = { installationId: activated.installationId, privateKey: pair.seed };
  });
  afterAll(async () => {
    await fake.close();
  });

  it('activate sends exactly {code, publicKey} and returns the installation, licence and key set', async () => {
    const pair = newInstallationKeyPair();
    const code = fake.issueCode();
    const res = await client.activate(code, pair.publicKey);

    const sent = fake.requests.filter((r) => r.path === '/v1/installations/activate').pop()!;
    expect(JSON.parse(sent.body)).toEqual({ code, publicKey: pair.publicKey });
    expect(res.installationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.license.payload.installation_id).toBe(res.installationId);
    expect(res.keySet.payload.type).toBe('keyset');
  });

  it('heartbeat and license requests carry X-Installation-Id, X-Timestamp, X-Nonce, X-Signature that the fake accepts', async () => {
    const before = fake.requests.length;

    const beat = await client.heartbeat(auth, BODY);
    const changed = await client.fetchLicence(auth);
    const unchanged = await client.fetchLicence(auth, 1);

    expect(beat.latestRevision).toBe(1);
    expect(Number.isNaN(Date.parse(beat.serverTime))).toBe(false);
    expect(changed.status).toBe('changed');
    expect(changed.status === 'changed' && (changed.envelope as any).payload.installation_id).toBe(
      auth.installationId,
    );
    expect(unchanged).toEqual({ status: 'unchanged' });

    const sent = fake.requests.slice(before);
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /v1/heartbeat',
      'GET /v1/license',
      'GET /v1/license',
    ]);
    for (const r of sent) {
      for (const h of SIGNED_HEADERS) expect(r.headers[h]).toEqual(expect.any(String));
      expect(r.headers['x-installation-id']).toBe(auth.installationId);
    }
    expect(JSON.parse(sent[0].body)).toEqual(BODY);
    expect(sent[2].headers['if-none-match']).toBe('"1"');
    // Each request gets its own nonce.
    expect(new Set(sent.map((r) => r.headers['x-nonce'])).size).toBe(3);
  });

  describe('the heartbeat answer', () => {
    afterEach(() => {
      fake.setHeartbeatAnswer(null);
      fake.setHeartbeatMode('phase3');
    });

    it('reads serverTime, latestRevision, releaseChannel and a valid target', async () => {
      fake.setHeartbeatAnswer({ releaseChannel: 'beta', target: TARGET });
      const beat = await client.heartbeat(auth, BODY);
      expect(beat).toEqual({ serverTime: expect.any(String), latestRevision: 1, releaseChannel: 'beta', target: TARGET });
    });

    it('target null is "nothing to do" (null), a missing target is "unknown" (undefined)', async () => {
      expect((await client.heartbeat(auth, BODY)).target).toBeNull();
      fake.setHeartbeatAnswer({ target: undefined, releaseChannel: undefined });
      const unknown = await client.heartbeat(auth, BODY);
      expect(unknown.target).toBeUndefined();
      expect(unknown.releaseChannel).toBeUndefined();
    });

    it('an older centre answers without the new fields: unknown, not null', async () => {
      fake.setHeartbeatMode('legacy');
      const beat = await client.heartbeat(auth, { version: '1.2.3' });
      expect(beat.target).toBeUndefined();
      expect(beat.releaseChannel).toBeUndefined();
      expect(beat.latestRevision).toBe(1);
    });

    it.each([
      ['a string', 'soon'],
      ['an array', []],
      ['a version that is not text', { ...TARGET, version: 5 }],
      ['an unknown channel', { ...TARGET, channel: 'nightly' }],
      ['a digest that is not sha256:<64 hex>', { ...TARGET, artifacts: [{ ...TARGET.artifacts[0], digest: 'sha256:abc' }] }],
      ['artifacts that are not a list', { ...TARGET, artifacts: 'x' }],
      ['a protocol range that is not whole numbers', { ...TARGET, protocolMin: 1.5 }],
      ['notes that are not text or null', { ...TARGET, notes: 7 }],
    ])('a malformed target (%s) is unknown (undefined), never null', async (_label, target) => {
      fake.setHeartbeatAnswer({ target });
      const beat = await client.heartbeat(auth, BODY);
      expect(beat.target).toBeUndefined();
      // The rest of the answer is still used.
      expect(beat.latestRevision).toBe(1);
    });

    it('notes may be null', async () => {
      fake.setHeartbeatAnswer({ target: { ...TARGET, notes: null } });
      expect((await client.heartbeat(auth, BODY)).target).toEqual({ ...TARGET, notes: null });
    });

    it('an unknown releaseChannel is ignored', async () => {
      fake.setHeartbeatAnswer({ releaseChannel: 'nightly' });
      expect((await client.heartbeat(auth, BODY)).releaseChannel).toBeUndefined();
    });
  });

  describe('crashReport', () => {
    afterEach(() => {
      fake.setRefusal(null);
      fake.setHeartbeatMode('phase3');
    });

    it('sends a signed POST /v1/crash-reports and returns the id of the 202', async () => {
      const before = fake.crashReports().length;
      const res = await client.crashReport(auth, { ...CRASH, reportId: '0b0c7f0e-3b1c-4c8e-9d58-6f1d2a7b9c12' });
      expect(res.id).toMatch(/^[0-9a-f-]{36}$/);
      const sent = fake.requests.filter((r) => r.path === '/v1/crash-reports').pop()!;
      for (const h of SIGNED_HEADERS) expect(sent.headers[h]).toEqual(expect.any(String));
      expect(JSON.parse(sent.body)).toEqual({ ...CRASH, reportId: '0b0c7f0e-3b1c-4c8e-9d58-6f1d2a7b9c12' });
      expect(fake.crashReports()).toHaveLength(before + 1);
    });

    it('the same reportId answers the same id and is stored once', async () => {
      const a = await client.crashReport(auth, CRASH);
      const stored = fake.crashReports().length;
      const b = await client.crashReport(auth, CRASH);
      expect(b.id).toBe(a.id);
      expect(fake.crashReports()).toHaveLength(stored);
    });

    it('a 422 with a code is a ParentRefusal carrying that code', async () => {
      const err = await caught(client.crashReport(auth, { ...CRASH, message: '' }));
      expect(err).toBeInstanceOf(ParentRefusal);
      expect(err).toMatchObject({ code: 'validation_error', status: 422 });
    });

    it('429 rate_limited is a refusal with its status, so the caller can back off instead of giving up', async () => {
      fake.setRefusal({ status: 429, code: 'rate_limited' });
      expect(await caught(client.crashReport(auth, CRASH))).toMatchObject({ code: 'rate_limited', status: 429 });
    });

    it('a centre without the route answers 404: a refusal, not "unavailable"', async () => {
      fake.setHeartbeatMode('legacy');
      expect(await caught(client.crashReport(auth, CRASH))).toMatchObject({ code: 'not_found', status: 404 });
    });

    it('a network failure is ParentUnavailable', async () => {
      const closed = await startFakeCentralAdmin();
      await closed.close();
      const offline = new CentralAdminClient({ baseUrl: closed.url, allowHttp: true });
      expect(await caught(offline.crashReport(auth, CRASH))).toBeInstanceOf(ParentUnavailable);
    });
  });

  it('the fake refuses a request signed with another key (so the acceptance above is real)', async () => {
    const other = newInstallationKeyPair();
    const err = await caught(client.heartbeat({ ...auth, privateKey: other.seed }, BODY));

    expect(err).toBeInstanceOf(ParentRefusal);
    expect(err).toMatchObject({ code: 'request_unauthenticated', status: 401 });
  });

  it('a newer licence revision comes back as changed when the held revision is old', async () => {
    fake.setLicence({ modules: ['hotel.core', 'hotel.channel'] });
    const res = await client.fetchLicence(auth, 1);

    expect(res.status).toBe('changed');
    expect(res.status === 'changed' && (res.envelope as any).payload.revision).toBe(2);
  });

  it('keySetsSince returns the sets issued after the given instant', async () => {
    const sets = await client.keySetsSince(fake.rootKeySet.payload.issued_at);

    expect(sets).toHaveLength(2);
    expect(sets[0].payload.keys.map((k) => k.key_id)).toEqual(['root-1', 'k2']);
    expect(sets[1].payload.keys.map((k) => k.key_id)).toEqual(['root-1', 'k2', 'k3']);
    const sent = fake.requests[fake.requests.length - 1];
    expect(sent.path).toBe(`/v1/keys?since=${encodeURIComponent(fake.rootKeySet.payload.issued_at)}`);
  });

  it('a 4xx answer with a code is a ParentRefusal carrying that code', async () => {
    const err = await caught(client.activate('NO-SUCH-CODE', newInstallationKeyPair().publicKey));

    expect(err).toBeInstanceOf(ParentRefusal);
    expect(err).toMatchObject({ code: 'activation_code_unknown', status: 404 });
  });

  it('a 5xx answer is ParentUnavailable, never a refusal', async () => {
    fake.setDown(true);
    try {
      const err = await caught(client.heartbeat(auth, BODY));
      expect(err).toBeInstanceOf(ParentUnavailable);
    } finally {
      fake.setDown(false);
    }
  });

  it('a redirect is not followed: the code and signed headers are never resent elsewhere', async () => {
    const elsewhere = await startFakeCentralAdmin();
    const before = fake.requests.length;
    fake.setRedirect(`${elsewhere.url}/v1/installations/activate`);
    try {
      const activation = await caught(client.activate(elsewhere.issueCode(), newInstallationKeyPair().publicKey));
      const beat = await caught(client.heartbeat(auth, BODY));

      expect(activation).toBeInstanceOf(ParentUnavailable);
      expect(beat).toBeInstanceOf(ParentUnavailable);
      expect(fake.requests.length).toBe(before + 2);
      expect(elsewhere.requests).toHaveLength(0);
    } finally {
      fake.setRedirect(null);
      await elsewhere.close();
    }
  });

  it('a network failure is ParentUnavailable', async () => {
    const closed = await startFakeCentralAdmin();
    await closed.close();
    const offline = new CentralAdminClient({ baseUrl: closed.url, allowHttp: true });

    expect(await caught(offline.keySetsSince('2020-01-01T00:00:00.000Z'))).toBeInstanceOf(ParentUnavailable);
  });

  it('a parent that never answers times out as ParentUnavailable', async () => {
    const hanging: Server = createServer(() => {
      /* never responds */
    });
    await new Promise<void>((r) => hanging.listen(0, '127.0.0.1', r));
    const { port } = hanging.address() as AddressInfo;
    try {
      const slow = new CentralAdminClient({ baseUrl: `http://127.0.0.1:${port}`, allowHttp: true, timeoutMs: 200 });
      const started = Date.now();
      const err = await caught(slow.keySetsSince('2020-01-01T00:00:00.000Z'));
      expect(err).toBeInstanceOf(ParentUnavailable);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      hanging.closeAllConnections();
      await new Promise((r) => hanging.close(r));
    }
  });

  it('defaults to a 15 s timeout', () => {
    expect(new CentralAdminClient({ baseUrl: 'https://admin.example.com' }).timeoutMs).toBe(15_000);
  });

  describe('URL policy', () => {
    it('http URL without permission: fails at construction', () => {
      expect(() => new CentralAdminClient({ baseUrl: 'http://admin.example.com' })).toThrow(
        /CENTRAL_ADMIN_ALLOW_HTTP/,
      );
      expect(() => new CentralAdminClient({ baseUrl: 'http://127.0.0.1:4100', allowHttp: false })).toThrow(
        /CENTRAL_ADMIN_ALLOW_HTTP/,
      );
    });

    it('https is accepted, and http only with allowHttp', () => {
      expect(() => new CentralAdminClient({ baseUrl: 'https://admin.example.com' })).not.toThrow();
      expect(() => new CentralAdminClient({ baseUrl: 'http://admin.example.com', allowHttp: true })).not.toThrow();
    });

    it('anything else is refused', () => {
      expect(() => new CentralAdminClient({ baseUrl: 'not a url' })).toThrow(/CENTRAL_ADMIN_URL/);
      expect(() => new CentralAdminClient({ baseUrl: 'ftp://admin.example.com', allowHttp: true })).toThrow(
        /CENTRAL_ADMIN_URL/,
      );
    });
  });
});
