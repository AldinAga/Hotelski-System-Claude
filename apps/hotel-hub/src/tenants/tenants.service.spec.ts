import { randomUUID } from 'node:crypto';
import { generateSigningKeyPair, signKeySet } from '@platform/licensing';
import { type FakeCentralAdmin, startFakeCentralAdmin } from '../../test/fake-central-admin';
import { parseRootKeySet, verifyPairingLicence } from './tenants.service';

// The licence check of pairing, case by case. Each refused licence differs from
// the accepted one in exactly one respect, so each case pins one check.
describe('verifyPairingLicence', () => {
  let fake: FakeCentralAdmin;
  const clientId = randomUUID();

  beforeAll(async () => {
    fake = await startFakeCentralAdmin();
  });
  afterAll(() => fake.close());

  const root = () => parseRootKeySet(JSON.stringify(fake.rootKeySet))!;

  it('accepts a hotel licence of the client signed by the rotated key, through the chain, and returns its installation_id', () => {
    const installationId = randomUUID();
    expect(verifyPairingLicence(fake.licence({ client_id: clientId, installation_id: installationId }), fake.keyChain, root(), clientId)).toBe(installationId);
  });

  it('refuses the same licence without the key chain (rotated key unknown)', () => {
    expect(verifyPairingLicence(fake.licence({ client_id: clientId }), [], root(), clientId)).toBeNull();
  });

  it('refuses a licence of another client', () => {
    expect(verifyPairingLicence(fake.licence({ client_id: randomUUID() }), fake.keyChain, root(), clientId)).toBeNull();
  });

  it('refuses a licence of another product', () => {
    expect(verifyPairingLicence(fake.licence({ client_id: clientId, product: 'pos' }), fake.keyChain, root(), clientId)).toBeNull();
  });

  it('refuses a licence whose signature does not verify', () => {
    expect(verifyPairingLicence(fake.licence({ client_id: clientId }, 'foreign'), fake.keyChain, root(), clientId)).toBeNull();
    const edited = fake.licence({ client_id: clientId });
    edited.payload.modules = ['hotel.core', 'hotel.website'];
    expect(verifyPairingLicence(edited, fake.keyChain, root(), clientId)).toBeNull();
  });

  it('parses HUB_ROOT_KEYSET as JSON or base64 and gives null for anything else', () => {
    const json = JSON.stringify(fake.rootKeySet);
    expect(parseRootKeySet(json)?.keys.map((k) => k.key_id)).toEqual(['root-1']);
    expect(parseRootKeySet(Buffer.from(json).toString('base64'))?.keys.map((k) => k.key_id)).toEqual(['root-1']);
    expect(parseRootKeySet(undefined)).toBeNull();
    expect(parseRootKeySet('{"issued_at":')).toBeNull();
    const tampered = JSON.parse(json);
    tampered.payload.issued_at = new Date().toISOString();
    expect(parseRootKeySet(JSON.stringify(tampered))).toBeNull();
  });

  it('pins the rotated set (signed by root-1, which that set retires) and then pairs a k2 licence with no chain', () => {
    const rotated = fake.keyChain[0];
    expect(rotated.key_id).toBe('root-1');
    expect(rotated.payload.keys.find((k) => k.key_id === 'root-1')?.active_until).not.toBeNull();
    const pinned = parseRootKeySet(JSON.stringify(rotated));
    expect(pinned?.keys.map((k) => k.key_id)).toEqual(['root-1', 'k2']);
    const installationId = randomUUID();
    expect(verifyPairingLicence(fake.licence({ client_id: clientId, installation_id: installationId }), [], pinned!, clientId)).toBe(installationId);
  });

  it('refuses a rotated set that was edited, or signed by another key under its key_id, naming root_keyset_invalid', () => {
    const reasons: string[] = [];
    const edited = JSON.parse(JSON.stringify(fake.keyChain[0]));
    edited.payload.keys[1].public_key = fake.rootKeySet.payload.keys[0].public_key;
    expect(parseRootKeySet(JSON.stringify(edited), (why) => reasons.push(why))).toBeNull();
    // The same payload, properly signed under key_id root-1, but with a private key that is not root-1's.
    const forged = signKeySet(fake.keyChain[0].payload, { keyId: 'root-1', privateKeyPem: generateSigningKeyPair().privateKeyPem });
    expect(parseRootKeySet(JSON.stringify(forged), (why) => reasons.push(why))).toBeNull();
    const empty = JSON.parse(JSON.stringify(fake.keyChain[0]));
    empty.payload.keys = [];
    expect(parseRootKeySet(JSON.stringify(empty), (why) => reasons.push(why))).toBeNull();
    expect(reasons).toEqual(['signature: bad_signature', 'signature: bad_signature', 'signature: bad_format']);
  });
});
