import { createHash } from 'node:crypto';
import { newExportToken } from './ical-feeds.service';

// The export token is shown once; the database keeps only its sha256 (column token_hash, CHECK ^[0-9a-f]{64}$).
const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('newExportToken', () => {
  it('the hash is the sha256 (hex) of the token, computed here independently', () => {
    const { token, hash } = newExportToken();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(sha256Hex(token));
  });

  it('the stored value is not the token, and does not contain it', () => {
    const { token, hash } = newExportToken();
    expect(hash).not.toBe(token);
    expect(hash).not.toContain(token);
  });

  it('the token is 32 random bytes in base64url: 43 characters, URL-safe alphabet', () => {
    const { token } = newExportToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('two calls give different tokens and different hashes', () => {
    const tokens = Array.from({ length: 20 }, () => newExportToken());
    expect(new Set(tokens.map((t) => t.token)).size).toBe(20);
    expect(new Set(tokens.map((t) => t.hash)).size).toBe(20);
  });

  it('returns exactly the token and its hash, nothing else', () => {
    expect(Object.keys(newExportToken()).sort()).toEqual(['hash', 'token']);
  });
});
