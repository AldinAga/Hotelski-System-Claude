import { randomBytes } from 'node:crypto';
import { generateSigningKeyPair, signKeySet } from '@platform/licensing';
import { startFakeCentralAdmin, type FakeCentralAdmin } from '../../test/fake-central-admin';
import { loadLicensingConfig, parseRootKeySet } from './licensing.config';

describe('licensing configuration', () => {
  let fake: FakeCentralAdmin;

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
  });
  afterAll(async () => {
    await fake.close();
  });

  describe('parseRootKeySet', () => {
    it('accepts the signed output of GET /v1/keys, as JSON or base64 of it', () => {
      const json = JSON.stringify(fake.rootKeySet);
      const expected = { issued_at: fake.rootKeySet.payload.issued_at, keys: fake.rootKeySet.payload.keys };

      expect(parseRootKeySet(json)).toEqual(expected);
      expect(parseRootKeySet(Buffer.from(json).toString('base64'))).toEqual(expected);
    });

    it('accepts a bare {issued_at, keys}', () => {
      const bare = { issued_at: fake.rootKeySet.payload.issued_at, keys: fake.rootKeySet.payload.keys };
      expect(parseRootKeySet(JSON.stringify(bare))).toEqual(bare);
    });

    it('returns null when unset', () => {
      expect(parseRootKeySet(undefined)).toBeNull();
      expect(parseRootKeySet('  ')).toBeNull();
    });

    it('refuses a signed set that does not verify against its own keys (truncated or edited paste)', () => {
      const edited = JSON.parse(JSON.stringify(fake.rootKeySet));
      edited.payload.issued_at = '2021-01-01T00:00:00.000Z';

      expect(() => parseRootKeySet(JSON.stringify(edited))).toThrow(/HOTEL_ROOT_KEYSET.*bad_signature/);
      expect(() => parseRootKeySet('{"issued_at":')).toThrow(/HOTEL_ROOT_KEYSET/);
      expect(() => parseRootKeySet('{"issued_at":"yesterday","keys":[]}')).toThrow(/HOTEL_ROOT_KEYSET/);
    });

    describe('after a rotation (the set is signed by a key the same set retires)', () => {
      const t0 = '2026-01-01T00:00:00.000Z';
      const t1 = '2026-02-01T00:00:00.000Z';
      const old = generateSigningKeyPair();
      const next = generateSigningKeyPair();
      const evil = generateSigningKeyPair();
      const keys = [
        { key_id: 'a', public_key: old.publicKey, active_from: t0, active_until: t1 },
        { key_id: 'b', public_key: next.publicKey, active_from: t1, active_until: null },
      ];
      const rotated = (signer: { keyId: string; privateKeyPem: string } = { keyId: 'a', privateKeyPem: old.privateKeyPem }) =>
        signKeySet({ type: 'keyset', issued_at: t1, keys }, signer);
      const invalid = (why: RegExp) => new RegExp(`HOTEL_ROOT_KEYSET is not a valid key set \\(root_keyset_invalid: .*${why.source}`);

      it('accepts what GET /v1/keys prints after two rotations, keeping the real key windows', async () => {
        const res = await fetch(`${fake.url}/v1/keys`);
        const latest = await res.json();
        expect(latest.key_id).toBe('k2');
        expect(latest.payload.keys.find((k: { key_id: string }) => k.key_id === 'k2').active_until).not.toBeNull();

        expect(parseRootKeySet(JSON.stringify(latest))).toEqual({ issued_at: latest.payload.issued_at, keys: latest.payload.keys });
        expect(parseRootKeySet(JSON.stringify(rotated()))?.keys).toEqual(keys);
      });

      it('refuses a set signed by a key that is not in it', () => {
        const foreign = rotated({ keyId: 'evil', privateKeyPem: evil.privateKeyPem });
        expect(() => parseRootKeySet(JSON.stringify(foreign))).toThrow(invalid(/unknown_key/));
      });

      it('refuses a set whose signer key_id is in it but whose signature is from another private key', () => {
        const forged = rotated({ keyId: 'a', privateKeyPem: evil.privateKeyPem });
        expect(() => parseRootKeySet(JSON.stringify(forged))).toThrow(invalid(/bad_signature/));
      });

      it('refuses a rotated set edited after signing (a public key swapped)', () => {
        const edited = JSON.parse(JSON.stringify(rotated()));
        edited.payload.keys[1].public_key = evil.publicKey;
        expect(() => parseRootKeySet(JSON.stringify(edited))).toThrow(invalid(/bad_signature/));
      });

      it('refuses a set signed by a key that was not active at its issued_at', () => {
        // The signer's own entry is opened only for the signature check; its real window still counts.
        const retiredBefore = signKeySet(
          { type: 'keyset', issued_at: t1, keys: [{ ...keys[0], active_until: '2026-01-15T00:00:00.000Z' }, keys[1]] },
          { keyId: 'a', privateKeyPem: old.privateKeyPem },
        );
        expect(() => parseRootKeySet(JSON.stringify(retiredBefore))).toThrow(invalid(/signer_not_active/));
        const late = signKeySet(
          { type: 'keyset', issued_at: t1, keys: [keys[0], { ...keys[1], active_from: '2026-03-01T00:00:00.000Z' }] },
          { keyId: 'b', privateKeyPem: next.privateKeyPem },
        );
        expect(() => parseRootKeySet(JSON.stringify(late))).toThrow(invalid(/unknown_key/));
      });

      it('refuses an empty set, signed or bare', () => {
        const empty = JSON.parse(JSON.stringify(rotated()));
        empty.payload.keys = [];
        expect(() => parseRootKeySet(JSON.stringify(empty))).toThrow(invalid(/bad_format/));
        expect(() => parseRootKeySet(JSON.stringify({ issued_at: t1, keys: [] }))).toThrow(invalid(/no keys/));
      });
    });
  });

  describe('loadLicensingConfig', () => {
    const full = () => ({
      CENTRAL_ADMIN_URL: fake.url,
      CENTRAL_ADMIN_ALLOW_HTTP: 'true',
      HOTEL_ROOT_KEYSET: JSON.stringify(fake.rootKeySet),
      HOTEL_SECRET_KEY: randomBytes(32).toString('base64url'),
    });

    it('builds client, root and secret box from a complete environment', () => {
      const c = loadLicensingConfig(full());

      expect(c.client).not.toBeNull();
      expect(c.rootKeySet?.issued_at).toBe(fake.rootKeySet.payload.issued_at);
      expect(c.secretBox).not.toBeNull();
    });

    it('leaves each missing or unusable part null so the API still boots', () => {
      expect(loadLicensingConfig({})).toEqual({ client: null, rootKeySet: null, secretBox: null });
      expect(loadLicensingConfig({ ...full(), HOTEL_SECRET_KEY: 'short' }).secretBox).toBeNull();
    });

    it('http URL without CENTRAL_ADMIN_ALLOW_HTTP=true: fails at startup', () => {
      expect(() => loadLicensingConfig({ ...full(), CENTRAL_ADMIN_ALLOW_HTTP: undefined })).toThrow(
        /CENTRAL_ADMIN_ALLOW_HTTP/,
      );
      expect(() => loadLicensingConfig({ ...full(), CENTRAL_ADMIN_ALLOW_HTTP: '1' })).toThrow(
        /CENTRAL_ADMIN_ALLOW_HTTP/,
      );
    });
  });
});
