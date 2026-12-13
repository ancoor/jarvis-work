/**
 * Backup file format (spec Module 21). Everything is packed, compressed, then encrypted with
 * AES-256-GCM, so the file is safe on an external drive, a network share or a cloud folder.
 *
 *   "JBK1" | 12-byte nonce | ciphertext | 16-byte tag
 *
 * The plaintext is gzip of: manifest JSON, then entries (name, bytes). The header is
 * authenticated, so a file from another tool, or one that was changed, fails to open instead of
 * producing wrong data. The key is derived from the master key (see `backupKeyFrom`); the same key,
 * shown to the owner as a recovery key, opens the file without the keychain.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const MAGIC = Buffer.from('JBK1');
const NONCE = 12;
const TAG = 16;

export interface Entry {
  name: string;
  data: Buffer;
}

export interface Manifest {
  format: 1;
  createdAt: string;
  app: 'jarvis';
  /** Names and sizes only, so a listing never needs the key. Kept inside the encrypted body. */
  entries: { name: string; bytes: number }[];
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

/** A 32-byte backup key derived from the master key, so no second secret has to be stored. */
export function backupKeyFrom(masterKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), 'jarvis-backup-v1', 32));
}

/** The recovery key as the owner stores it: 64 hex characters in groups of eight. */
export const formatRecoveryKey = (key: Buffer): string => (key.toString('hex').match(/.{8}/g) ?? []).join('-');

export function parseRecoveryKey(text: string): Buffer {
  const hex = text.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new BackupError('That is not a valid recovery key (it should be 64 hexadecimal characters).');
  return Buffer.from(hex, 'hex');
}

function pack(entries: readonly Entry[], createdAt: Date): Buffer {
  const manifest: Manifest = { format: 1, createdAt: createdAt.toISOString(), app: 'jarvis', entries: entries.map((e) => ({ name: e.name, bytes: e.data.length })) };
  const m = Buffer.from(JSON.stringify(manifest));
  const parts: Buffer[] = [Buffer.alloc(4), m];
  parts[0]!.writeUInt32BE(m.length);
  for (const e of entries) parts.push(e.data);
  return Buffer.concat(parts);
}

function unpack(body: Buffer): { manifest: Manifest; entries: Entry[] } {
  if (body.length < 4) throw new BackupError('The backup is damaged.');
  const mLen = body.readUInt32BE(0);
  if (4 + mLen > body.length) throw new BackupError('The backup is damaged.');
  let manifest: Manifest;
  try {
    manifest = JSON.parse(body.subarray(4, 4 + mLen).toString('utf8')) as Manifest;
  } catch {
    throw new BackupError('The backup is damaged.');
  }
  if (manifest.format !== 1 || manifest.app !== 'jarvis' || !Array.isArray(manifest.entries)) throw new BackupError('This is not a JARVIS backup, or it is from a newer version.');
  let at = 4 + mLen;
  const entries: Entry[] = [];
  for (const e of manifest.entries) {
    if (typeof e.name !== 'string' || !Number.isInteger(e.bytes) || e.bytes < 0 || at + e.bytes > body.length) throw new BackupError('The backup is damaged.');
    entries.push({ name: e.name, data: Buffer.from(body.subarray(at, at + e.bytes)) });
    at += e.bytes;
  }
  if (at !== body.length) throw new BackupError('The backup is damaged.');
  return { manifest, entries };
}

export function seal(entries: readonly Entry[], key: Buffer, createdAt: Date = new Date()): Buffer {
  if (key.length !== 32) throw new BackupError('The backup key must be 32 bytes.');
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(MAGIC);
  const enc = Buffer.concat([cipher.update(gzipSync(pack(entries, createdAt))), cipher.final()]);
  return Buffer.concat([MAGIC, nonce, enc, cipher.getAuthTag()]);
}

export function open(file: Buffer, key: Buffer): { manifest: Manifest; entries: Entry[] } {
  if (file.length < MAGIC.length + NONCE + TAG || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupError('This is not a JARVIS backup file.');
  const nonce = file.subarray(MAGIC.length, MAGIC.length + NONCE);
  const tag = file.subarray(file.length - TAG);
  const enc = file.subarray(MAGIC.length + NONCE, file.length - TAG);
  try {
    const d = createDecipheriv('aes-256-gcm', key, nonce);
    d.setAAD(MAGIC);
    d.setAuthTag(tag);
    return unpack(gunzipSync(Buffer.concat([d.update(enc), d.final()])));
  } catch (e) {
    if (e instanceof BackupError) throw e;
    throw new BackupError('The backup could not be opened: wrong key, or the file was changed or damaged.');
  }
}
