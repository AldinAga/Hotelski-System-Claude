import { Body, Controller, Get, HttpCode, Ip, Param, Post, Put, Req } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { type CallbackRequest, parseAllowedOrigins, trustedProxy } from '../src/http';
import { createTestApp } from './app';

// Probe routes at the exact paths of the three exceptions in src/http.ts, plus
// an ordinary one. Without a route a refused request and a missing one could
// both look like "not 2xx"; every expectation below names its status.
@Controller()
class ProbeController {
  @Post('v1/public/:key/probe')
  @HttpCode(200)
  publicProbe(@Body() body: unknown) {
    return { body };
  }

  @Post('v1/probe')
  @HttpCode(200)
  privateProbe(@Body() body: unknown) {
    return { body };
  }

  @Put('v1/sync/blobs/:sha')
  @HttpCode(200)
  blob(@Param('sha') sha: string, @Body() body: unknown) {
    return { sha, bytes: Buffer.isBuffer(body) ? body.length : null };
  }

  @Post('v1/payments/callback/:provider')
  @HttpCode(200)
  callback(@Req() req: CallbackRequest) {
    return { raw: req.rawBody.toString('utf8'), parsed: Buffer.isBuffer(req.body) };
  }

  @Get('v1/ip')
  ip(@Ip() ip: string) {
    return { ip };
  }
}

const SHA = 'a'.repeat(64);
const FOREIGN = 'http://192.168.1.199:3100';

describe('hub HTTP rules (src/http.ts)', () => {
  let app: INestApplication;

  async function start(env: Record<string, string | undefined> = {}) {
    ({ app } = await createTestApp({ controllers: [ProbeController], env }));
    return app.getHttpServer();
  }

  afterEach(async () => {
    await app?.close();
  });

  it('an ordinary unsafe request from another origin is 403 origin_refused; from its own host it passes', async () => {
    const server = await start();
    const refused = await request(server).post('/v1/probe').set('Origin', FOREIGN).send({ a: 1 }).expect(403);
    expect(refused.body.code).toBe('origin_refused');
    await request(server).post('/v1/probe').set('Host', 'hub.test').set('Origin', 'http://hub.test').send({ a: 1 }).expect(200, { body: { a: 1 } });
    // Scripts without Origin and Sec-Fetch-Site pass.
    await request(server).post('/v1/probe').send({ a: 1 }).expect(200);
  });

  it('HUB_WEB_ORIGIN replaces the same-host rule with its list', async () => {
    const server = await start({ HUB_WEB_ORIGIN: 'https://book.demo-hotel.rs' });
    await request(server).post('/v1/probe').set('Origin', 'https://book.demo-hotel.rs').send({}).expect(200);
    await request(server).post('/v1/probe').set('Host', 'hub.test').set('Origin', 'http://hub.test').send({}).expect(403);
  });

  it('/v1/public/* has no Origin rule but still takes JSON only', async () => {
    const server = await start();
    await request(server).post('/v1/public/pk_demo/probe').set('Origin', 'https://www.demo-hotel.rs').send({ a: 1 }).expect(200, { body: { a: 1 } });
    const res = await request(server).post('/v1/public/pk_demo/probe').set('Content-Type', 'text/plain').send('a=1').expect(415);
    expect(res.body.code).toBe('unsupported_media_type');
  });

  it('other routes take JSON only, up to 100 kB', async () => {
    const server = await start();
    await request(server).post('/v1/probe').set('Content-Type', 'application/x-www-form-urlencoded').send('a=1').expect(415);
    await request(server).post('/v1/probe').send({ big: 'x'.repeat(101 * 1024) }).expect(413);
  });

  it('PUT /v1/sync/blobs/:sha256 takes raw WebP, JPEG or PNG up to 5 MB, nothing else', async () => {
    const server = await start();
    for (const type of ['image/webp', 'image/jpeg', 'image/png']) {
      await request(server).put(`/v1/sync/blobs/${SHA}`).set('Content-Type', type).send(Buffer.alloc(200 * 1024)).expect(200, { sha: SHA, bytes: 200 * 1024 });
    }
    await request(server).put(`/v1/sync/blobs/${SHA}`).set('Content-Type', 'image/gif').send(Buffer.alloc(10)).expect(415);
    await request(server).put(`/v1/sync/blobs/${SHA}`).set('Content-Type', 'image/webp').send(Buffer.alloc(5 * 1024 * 1024 + 1)).expect(413);
    // The exception is the exact path: a malformed hash falls back to the JSON rule.
    await request(server).put('/v1/sync/blobs/not-a-hash').set('Content-Type', 'image/webp').send(Buffer.alloc(10)).expect(415);
  });

  it('POST /v1/payments/callback/:provider keeps any body byte for byte up to 64 kB, from any origin', async () => {
    const server = await start();
    const form = 'status=paid&amount=1250000&sig=abc';
    await request(server)
      .post('/v1/payments/callback/mock')
      .set('Origin', 'https://pay.example')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(form)
      .expect(200, { raw: form, parsed: true });
    const json = '{"b":2,  "a":1}';
    await request(server).post('/v1/payments/callback/mock').set('Content-Type', 'application/json').send(json).expect(200, { raw: json, parsed: true });
    await request(server).post('/v1/payments/callback/mock').set('Content-Type', 'text/plain').send('x'.repeat(64 * 1024 + 1)).expect(413);
  });

  // The exceptions are exact: a longer path, another method or a lookalike prefix keeps the Origin rule.
  it.each([
    ['post', '/v1/payments/callback/mock/x'],
    ['put', '/v1/payments/callback/mock'],
    ['post', '/v1/publicx'],
  ] as const)('%s %s from another origin is 403 origin_refused', async (method, path) => {
    const server = await start();
    const res = await request(server)[method](path).set('Origin', FOREIGN).send({ a: 1 });
    expect([res.status, res.body.code]).toEqual([403, 'origin_refused']);
  });

  it('X-Forwarded-For is ignored unless the peer is HUB_TRUSTED_PROXY', async () => {
    let server = await start();
    const direct = await request(server).get('/v1/ip').set('X-Forwarded-For', '203.0.113.9').expect(200);
    expect(direct.body.ip).not.toBe('203.0.113.9');
    await app.close();
    server = await start({ HUB_TRUSTED_PROXY: 'loopback' });
    await request(server).get('/v1/ip').set('X-Forwarded-For', '203.0.113.9').expect(200, { ip: '203.0.113.9' });
  });

  it('settings are parsed strictly', () => {
    expect(trustedProxy(undefined)).toBe(false);
    expect(trustedProxy('  ')).toBe(false);
    expect(trustedProxy('172.20.0.5')).toBe('172.20.0.5');
    expect(parseAllowedOrigins(' ')).toBeNull();
    expect(parseAllowedOrigins('https://a.rs, http://b.rs:4211')).toEqual(['https://a.rs', 'http://b.rs:4211']);
    expect(() => parseAllowedOrigins('https://a.rs/booking')).toThrow(/HUB_WEB_ORIGIN/);
  });
});
