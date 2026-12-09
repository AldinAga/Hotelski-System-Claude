import { HubInboundRegistry } from './hub-inbound.registry';
import { BACKOFF_MAX_MS, BACKOFF_MIN_MS, hubOrigin, nextBackoff, syncUrl } from './hub-link.service';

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

  it('syncUrl is the same origin with ws(s) and /v1/sync', () => {
    expect(syncUrl('http://192.168.1.199:4210')).toBe('ws://192.168.1.199:4210/v1/sync');
    expect(syncUrl('https://hub.example.com')).toBe('wss://hub.example.com/v1/sync');
  });

  it('the inbound registry refuses a second handler for the same type', () => {
    const registry = new HubInboundRegistry();
    registry.register('request.new', async () => undefined);
    expect(() => registry.register('request.new', async () => undefined)).toThrow(/request\.new/);
    expect(registry.get('request.new')).toBeDefined();
    expect(registry.get('payment.result')).toBeUndefined();
  });
});
