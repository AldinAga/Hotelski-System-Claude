import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Injectable } from '@nestjs/common';

const SHA256 = /^[0-9a-f]{64}$/;

/** The compose volume hotel-media-claude is mounted here in hotel-api-claude. */
export const DEFAULT_MEDIA_DIR = '/data/media';

/**
 * Files addressed by their SHA-256 under HOTEL_MEDIA_DIR/<first 2 chars>/<sha256>.
 * The same content is one file, written once. The directory is read when the
 * app starts and nothing is touched on disk until the first put.
 *
 * shortcut: WebP sizes of deleted photos stay on disk (a published site version
 * may still name them); a sweep of unreferenced files comes when disk use matters.
 */
@Injectable()
export class MediaStore {
  readonly dir = process.env.HOTEL_MEDIA_DIR || DEFAULT_MEDIA_DIR;

  private path(sha256: string): string {
    // The hash becomes a path: anything but 64 hex characters could walk out of the directory.
    if (!SHA256.test(sha256)) throw new Error(`MediaStore: not a sha256: ${sha256}`);
    return join(this.dir, sha256.slice(0, 2), sha256);
  }

  async has(sha256: string): Promise<boolean> {
    try {
      await access(this.path(sha256));
      return true;
    } catch {
      return false;
    }
  }

  async put(sha256: string, data: Buffer): Promise<void> {
    if (await this.has(sha256)) return;
    const path = this.path(sha256);
    await mkdir(dirname(path), { recursive: true });
    // Written beside it and renamed: a reader never sees half a file.
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, path);
  }

  /** Deletes the file; one already gone is fine. */
  async remove(sha256: string): Promise<void> {
    try {
      await unlink(this.path(sha256));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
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
