/**
 * Remote access: use JARVIS from a phone (or any browser) while it keeps running on this computer.
 *
 * Nothing here opens the computer to the network by itself. When switched on, the API also listens on one fixed port on this computer's
 * own loopback address; the owner then publishes that port privately with Tailscale (`tailscale serve`), which gives the phone an
 * HTTPS address that only the owner's own devices can reach. A phone signs in once with a short code the desktop app shows, and gets
 * its own long token. Only a hash of that token is kept, and any device can be revoked.
 *
 * State is kept in a small file in the data folder (like the UI state), not the database: it has to survive restarts while the
 * desktop app's own token changes on every launch.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface PairedDevice { id: string; name: string; createdAt: string; lastSeen: string | null }
interface StoredDevice extends PairedDevice { hash: string }
interface State { enabled: boolean; devices: StoredDevice[] }

/** Letters and digits that cannot be misread (no 0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_MINUTES = 5;
const MAX_WRONG = 5;
const LOCK_MS = 60_000;

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const code = (): string => Array.from(randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
/** The code as shown: "ABCD-EFGH". Typed codes are compared without dashes, spaces or case. */
export const showCode = (c: string): string => `${c.slice(0, 4)}-${c.slice(4)}`;
const norm = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export class RemoteAccess {
  readonly #file: string;
  readonly #now: () => number;
  #state: State | undefined;
  #pairing: { code: string; expiresAt: number } | null = null;
  #wrong = 0;
  #lockedUntil = 0;
  #seen = new Map<string, number>();
  #lastSaved = 0;

  constructor(dataDir: string, now: () => number = Date.now) {
    this.#file = join(dataDir, 'remote-access.json');
    this.#now = now;
  }

  async #load(): Promise<State> {
    if (this.#state) return this.#state;
    try {
      const j = JSON.parse(await readFile(this.#file, 'utf8')) as Partial<State>;
      this.#state = {
        enabled: j.enabled === true,
        devices: Array.isArray(j.devices) ? j.devices.filter((d) => d && typeof d.id === 'string' && typeof d.hash === 'string') : [],
      };
    } catch {
      this.#state = { enabled: false, devices: [] };
    }
    return this.#state;
  }

  async #save(): Promise<void> {
    const s = await this.#load();
    await mkdir(dirname(this.#file), { recursive: true });
    const tmp = `${this.#file}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2));
    await rename(tmp, this.#file);
    this.#lastSaved = this.#now();
  }

  async enabled(): Promise<boolean> { return (await this.#load()).enabled; }

  async setEnabled(on: boolean): Promise<void> {
    (await this.#load()).enabled = on;
    if (!on) this.#pairing = null;
    await this.#save();
  }

  async devices(): Promise<PairedDevice[]> {
    const s = await this.#load();
    return s.devices.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeen: this.#seenAt(d) }));
  }

  #seenAt(d: StoredDevice): string | null {
    const t = this.#seen.get(d.id);
    return t ? new Date(t).toISOString() : d.lastSeen;
  }

  /** A fresh one-time code, valid for a few minutes. A new one replaces the old. */
  newPairing(): { code: string; expiresAt: string } {
    this.#pairing = { code: code(), expiresAt: this.#now() + PAIRING_MINUTES * 60_000 };
    return { code: showCode(this.#pairing.code), expiresAt: new Date(this.#pairing.expiresAt).toISOString() };
  }

  /**
   * Trade a code for a device token. Returns the token once (it is not stored, only its hash). Wrong guesses are limited: after five
   * the door shuts for a minute, and a code that has been used or has expired never works again.
   */
  async pair(given: string, name: string): Promise<{ ok: true; token: string; id: string } | { ok: false; reason: 'locked' | 'invalid'; retryInSeconds?: number }> {
    const now = this.#now();
    if (now < this.#lockedUntil) return { ok: false, reason: 'locked', retryInSeconds: Math.ceil((this.#lockedUntil - now) / 1000) };
    const p = this.#pairing;
    const a = Buffer.from(norm(given).padEnd(16, '#'));
    const b = Buffer.from((p?.code ?? '').padEnd(16, '#'));
    const good = !!p && p.expiresAt > now && a.length === b.length && timingSafeEqual(a, b) && norm(given).length === 8;
    if (!good) {
      this.#wrong += 1;
      if (this.#wrong >= MAX_WRONG) { this.#lockedUntil = now + LOCK_MS; this.#wrong = 0; this.#pairing = null; }
      return { ok: false, reason: 'invalid' };
    }
    this.#pairing = null;
    this.#wrong = 0;
    const s = await this.#load();
    const token = randomBytes(32).toString('hex');
    const device: StoredDevice = { id: randomBytes(6).toString('hex'), name: name.trim().slice(0, 60) || 'Phone', createdAt: new Date(now).toISOString(), lastSeen: new Date(now).toISOString(), hash: sha(token) };
    s.devices.push(device);
    await this.#save();
    return { ok: true, token, id: device.id };
  }

  /** Is this a token of a paired device? Remembers when it was last used (written to disk at most once a minute). */
  async check(token: string): Promise<boolean> {
    const s = await this.#load();
    if (!s.enabled || token.length < 32) return false;
    const h = Buffer.from(sha(token));
    let hit: StoredDevice | undefined;
    for (const d of s.devices) {
      const dh = Buffer.from(d.hash);
      if (dh.length === h.length && timingSafeEqual(dh, h)) hit = d;
    }
    if (!hit) return false;
    this.#seen.set(hit.id, this.#now());
    if (this.#now() - this.#lastSaved > 60_000) { hit.lastSeen = new Date(this.#now()).toISOString(); void this.#save().catch(() => {}); }
    return true;
  }

  async revoke(id: string): Promise<boolean> {
    const s = await this.#load();
    const before = s.devices.length;
    s.devices = s.devices.filter((d) => d.id !== id);
    this.#seen.delete(id);
    if (s.devices.length === before) return false;
    await this.#save();
    return true;
  }
}

/** Where the built web app is: JARVIS_WEB_DIR, a `web` folder beside the program or in the data folder, or the repo's apps/desktop/dist found by walking up. */
export function findWebDir(env: NodeJS.ProcessEnv, dataDir: string, exists: (p: string) => boolean): string | undefined {
  const has = (d: string): boolean => exists(join(d, 'index.html'));
  if (env['JARVIS_WEB_DIR']) return has(env['JARVIS_WEB_DIR']) ? env['JARVIS_WEB_DIR'] : undefined;
  const direct = [join(dirname(process.execPath), 'web'), join(dataDir, 'web')];
  for (const d of direct) if (has(d)) return d;
  for (const start of [dirname(process.execPath), process.cwd()]) {
    let dir = start;
    for (let i = 0; i < 8; i++) {
      const c = join(dir, 'apps', 'desktop', 'dist');
      if (has(c)) return c;
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return undefined;
}
