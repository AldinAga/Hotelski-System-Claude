import { randomUUID } from 'node:crypto';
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
});
