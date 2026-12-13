/**
 * Filesystem content-addressed blob store (spec 3.1: blobs under %APPDATA%).
 * Originals are written once under their SHA-256 hash and never modified, so
 * ingesting the same bytes twice is a no-op. Sharded two levels for directory
 * hygiene. Node-only (fs); the browser/webview never touches this.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { BlobStore } from './ports.ts';

export class FileSystemBlobStore implements BlobStore {
  readonly #root: string;
  constructor(root: string) {
    this.#root = root;
  }

  async put(bytes: Uint8Array): Promise<string> {
    const hash = createHash('sha256').update(bytes).digest('hex');
    const path = this.#pathFor(hash);
    if (!(await exists(path))) {
      await mkdir(dirname(path), { recursive: true });
      // Write to a temp name then rename, so a reader never sees a partial blob.
      const tmp = `${path}.tmp-${process.pid}`;
      await writeFile(tmp, bytes, { flag: 'wx' }).catch(async (e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e;
      });
      try {
        const { rename } = await import('node:fs/promises');
        await rename(tmp, path);
      } catch {
        /* another writer won the race; the blob exists now */
      }
    }
    return hash;
  }

  async get(hash: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await readFile(this.#pathFor(hash)));
    } catch {
      return undefined;
    }
  }

  #pathFor(hash: string): string {
    return join(this.#root, hash.slice(0, 2), hash.slice(2, 4), hash);
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
