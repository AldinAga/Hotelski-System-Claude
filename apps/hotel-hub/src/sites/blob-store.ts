import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Injectable } from '@nestjs/common';

const SHA256 = /^[0-9a-f]{64}$/;

/** The compose volume hotel-hub-media-claude is mounted here in hotel-hub-api-claude. */
export const DEFAULT_HUB_MEDIA_DIR = '/data/media';

/**
 * Image files by SHA-256 under HUB_MEDIA_DIR/<first 2 chars>/<sha256> (plan R3).
 * shortcut: disk only; an S3BlobStore with the same two methods and the same
 * keys replaces it when the hub leaves one machine (MinIO, spec §6.2).
 */
@Injectable()
export class BlobStore {
  readonly dir = process.env.HUB_MEDIA_DIR || DEFAULT_HUB_MEDIA_DIR;

  private path(sha256: string): string {
    // The hash becomes a path: anything but 64 hex characters could walk out of the directory.
    if (!SHA256.test(sha256)) throw new Error(`BlobStore: not a sha256: ${sha256}`);
    return join(this.dir, sha256.slice(0, 2), sha256);
  }

  async put(sha256: string, data: Buffer): Promise<void> {
    const path = this.path(sha256);
    try {
      await access(path);
      return;
    } catch {
      // not there yet
    }
    await mkdir(dirname(path), { recursive: true });
    // Written beside it and renamed: a reader never sees half a file.
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, path);
  }

  /** The file, or null when there is none. */
  async get(sha256: string): Promise<Buffer | null> {
    try {
      return await readFile(this.path(sha256));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }
}

/** The image type from the file's first bytes (WebP, JPEG or PNG), or null for anything else. */
export function imageType(data: Buffer): 'image/webp' | 'image/jpeg' | 'image/png' | null {
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}
