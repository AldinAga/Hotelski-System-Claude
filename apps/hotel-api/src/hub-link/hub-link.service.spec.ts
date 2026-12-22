import type { HotelToHub } from '@hotel/hub-protocol';
import { HubInboundRegistry } from './hub-inbound.registry';
import { streamOf } from './hub-outbox.service';
import { BACKOFF_MAX_MS, BACKOFF_MIN_MS, hubOrigin, nextBackoff, syncUrl, upgradeRefusal } from './hub-link.service';

// Mutation: in upgradeRefusal() make 403 return 'hub_refused' again (the old `401 || 403` branch) -> the 403 case fails.
describe('upgradeRefusal', () => {
  it('401 is a refused credential, 403 a licence that is not active, anything else an unreachable hub', () => {
    expect(upgradeRefusal(401)).toBe('hub_refused');
    expect(upgradeRefusal(403)).toBe('hub_not_licensed');
    expect(upgradeRefusal(503)).toBe('hub_unreachable');
    expect(upgradeRefusal(undefined)).toBe('hub_unreachable');
  });
});

describe('hub link helpers', () => {
  it('reconnect backoff doubles from 1 s and stays at 60 s', () => {
    const seen = [BACKOFF_MIN_MS];
    for (let i = 0; i < 8; i++) seen.push(nextBackoff(seen[seen.length - 1]));
    expect(seen).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
    expect(BACKOFF_MAX_MS).toBe(60_000);
  });

  it('hubOrigin keeps the http(s) origin of what the owner typed and refuses anything else', () => {
    expect(hubOrigin(' http://192.168.1.199:4210/v1/pair?x=1#y ')).toBe('http://192.168.1.199:4210');
    expect(hubOrigin('https://hub.example.com')).toBe('https://hub.example.com');
    for (const bad of ['ftp://hub.example.com', 'ws://hub.example.com', 'https://user:pw@hub.example.com', 'hub.example.com', '']) {
      expect([bad, hubOrigin(bad)]).toEqual([bad, null]);
    }
  });

  it('hubOrigin takes plain http only to a private host: a public one needs https (A-6)', () => {
    for (const ok of ['http://localhost:4210', 'http://127.0.0.1:4210', 'http://10.1.2.3', 'http://172.16.0.9', 'http://172.31.255.1', 'http://192.168.1.199:4211', 'http://169.254.1.1', 'http://[::1]:4210', 'http://[fd00::1]', 'http://hotel-hub-api-claude:4210', 'http://hub-web.example.test', 'http://nas.local']) {
      expect([ok, hubOrigin(ok)]).toEqual([ok, new URL(ok).origin]);
    }
    for (const bad of ['http://hub.example.com', 'http://203.0.113.7:4210', 'http://172.32.0.1', 'http://192.169.1.1', 'http://8.8.8.8', 'http://[2001:db8::1]', 'http://hub.example.com.evil.test.com']) {
      expect([bad, hubOrigin(bad)]).toEqual([bad, null]);
    }
    expect(hubOrigin('https://203.0.113.7')).toBe('https://203.0.113.7');
  });

  it('syncUrl is the same origin with ws(s) and /v1/sync', () => {
    expect(syncUrl('http://192.168.1.199:4210')).toBe('ws://192.168.1.199:4210/v1/sync');
    expect(syncUrl('https://hub.example.com')).toBe('wss://hub.example.com/v1/sync');
  });

  it('streamOf: one stream each for ARI, settings and the site; one per request, payment link and portal', () => {
    const m = (type: string, payload: object) => ({ id: 'x', type, at: 'x', payload }) as unknown as HotelToHub;
    expect(streamOf(m('ari.delta', {}))).toBe('ari');
    expect(streamOf(m('settings.public', {}))).toBe('settings');
    expect(streamOf(m('site.publish', {}))).toBe('site');
    expect(streamOf(m('site.rollback', {}))).toBe('site');
    expect(streamOf(m('request.outcome', { requestId: 'r1' }))).toBe('request:r1');
    expect(streamOf(m('card_link.create', { linkId: 'l1' }))).toBe('card_link:l1');
    expect(streamOf(m('portal.invite', { portalId: 'p1' }))).toBe('portal:p1');
    expect(streamOf(m('portal.revoke', { portalId: 'p1' }))).toBe('portal:p1');
  });

  it('the inbound registry refuses a second handler for the same type', () => {
    const registry = new HubInboundRegistry();
    registry.register('request.new', async () => undefined);
    expect(() => registry.register('request.new', async () => undefined)).toThrow(/request\.new/);
    expect(registry.get('request.new')).toBeDefined();
    expect(registry.get('payment.result')).toBeUndefined();
  });
});
