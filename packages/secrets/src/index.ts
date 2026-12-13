/**
 * @jarvis/secrets — platform-neutral secret storage (spec 5.11, 12.6, Part 18 seam 5).
 *
 * Envelope encryption: every secret gets its own random AES-256-GCM data key.
 * The data key is wrapped (AES-256-GCM again) by a master key obtained from a
 * MasterKeyProvider: the OS keychain via the Tauri shell on desktop, a
 * passphrase-derived key for headless runs, or memory in tests.
 *
 * Nothing in this package logs, prints or returns plaintext except get().
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

// ---------- Public types ----------

export type SecretKind = 'provider_api_key' | 'oauth_refresh_token' | 'oauth_access_token' | 'webhook_secret' | 'local_endpoint_token' | 'other';

export interface SecretMetadata {
  id: string;
  userId: string;
  kind: SecretKind;
  label: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface NewSecret {
  userId: string;
  kind: SecretKind;
  label: string;
}

/** What is persisted. Safe to store in Postgres or a file: no plaintext, no raw keys. */
export interface SecretRecord extends SecretMetadata {
  algorithm: 'aes-256-gcm';
  masterKeyId: string;
  /** base64: nonce || ciphertext || tag of the data key, under the master key */
  wrappedKey: string;
  /** base64: nonce || ciphertext || tag of the value, under the data key */
  ciphertext: string;
}

export interface SecretRepository {
  insert(record: SecretRecord): Promise<void>;
  update(record: SecretRecord): Promise<void>;
  get(id: string): Promise<SecretRecord | undefined>;
  delete(id: string): Promise<void>;
  listByUser(userId: string): Promise<SecretRecord[]>;
  listAll(): Promise<SecretRecord[]>;
}

export interface MasterKeyProvider {
  /** 32 bytes. Callers must not retain it longer than the operation. */
  getMasterKey(): Promise<Buffer>;
  /** Stable identifier of this master key (not derived from its bytes in a reversible way). */
  keyId(): Promise<string>;
}

export interface AuditEvent {
  action: 'put' | 'get' | 'update' | 'delete' | 'rotate';
  secretId: string;
  userId?: string;
  at: string;
}

export type SecretErrorCode = 'not_found' | 'integrity_failure' | 'invalid_record';

export class SecretError extends Error {
  override readonly name = 'SecretError';
  readonly code: SecretErrorCode;
  constructor(code: SecretErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface SecretStore {
  put(meta: NewSecret, value: string): Promise<string>;
  get(id: string, scope?: { userId?: string }): Promise<string>;
  update(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
  list(userId: string): Promise<SecretMetadata[]>;
  rotateMasterKey(next: MasterKeyProvider): Promise<void>;
}

// ---------- Implementation ----------

const ALG = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface EnvelopeSecretStoreOptions {
  masterKey: MasterKeyProvider;
  repository: SecretRepository;
  audit?: (event: AuditEvent) => void | Promise<void>;
  now?: () => number;
}

export class EnvelopeSecretStore implements SecretStore {
  #master: MasterKeyProvider;
  readonly #repo: SecretRepository;
  readonly #audit: (event: AuditEvent) => void | Promise<void>;
  readonly #now: () => number;

  constructor(options: EnvelopeSecretStoreOptions) {
    this.#master = options.masterKey;
    this.#repo = options.repository;
    this.#audit = options.audit ?? (() => {});
    this.#now = options.now ?? (() => Date.now());
  }

  async put(meta: NewSecret, value: string): Promise<string> {
    const id = randomUUID();
    const ts = new Date(this.#now()).toISOString();
    const base: SecretMetadata = { id, userId: meta.userId, kind: meta.kind, label: meta.label, version: 1, createdAt: ts, updatedAt: ts };
    const record = await this.#encrypt(base, value);
    await this.#repo.insert(record);
    await this.#audit({ action: 'put', secretId: id, userId: meta.userId, at: ts });
    return id;
  }

  async get(id: string, scope: { userId?: string } = {}): Promise<string> {
    const rec = await this.#repo.get(id);
    if (!rec || (scope.userId !== undefined && rec.userId !== scope.userId)) throw new SecretError('not_found', `secret ${id} not found`);
    const value = await this.#decrypt(rec);
    await this.#audit({ action: 'get', secretId: id, userId: rec.userId, at: new Date(this.#now()).toISOString() });
    return value;
  }

  async update(id: string, value: string): Promise<void> {
    const rec = await this.#repo.get(id);
    if (!rec) throw new SecretError('not_found', `secret ${id} not found`);
    const ts = new Date(this.#now()).toISOString();
    const next = await this.#encrypt({ ...metaOf(rec), version: rec.version + 1, updatedAt: ts }, value);
    await this.#repo.update(next);
    await this.#audit({ action: 'update', secretId: id, userId: rec.userId, at: ts });
  }

  async delete(id: string): Promise<void> {
    const rec = await this.#repo.get(id);
    if (!rec) throw new SecretError('not_found', `secret ${id} not found`);
    await this.#repo.delete(id);
    await this.#audit({ action: 'delete', secretId: id, userId: rec.userId, at: new Date(this.#now()).toISOString() });
  }

  async list(userId: string): Promise<SecretMetadata[]> {
    return (await this.#repo.listByUser(userId)).map(metaOf);
  }

  /** Re-wrap every data key under the new master key. Values are not re-encrypted. */
  async rotateMasterKey(next: MasterKeyProvider): Promise<void> {
    const oldKey = await this.#master.getMasterKey();
    const newKey = await next.getMasterKey();
    const newId = await next.keyId();
    try {
      for (const rec of await this.#repo.listAll()) {
        const dataKey = unwrap(rec.wrappedKey, oldKey, keyAad(rec));
        const rewrapped: SecretRecord = { ...rec, masterKeyId: newId };
        rewrapped.wrappedKey = wrap(dataKey, newKey, keyAad(rewrapped));
        dataKey.fill(0);
        await this.#repo.update(rewrapped);
        await this.#audit({ action: 'rotate', secretId: rec.id, userId: rec.userId, at: new Date(this.#now()).toISOString() });
      }
      this.#master = next;
    } finally {
      oldKey.fill(0);
      newKey.fill(0);
    }
  }

  async #encrypt(meta: SecretMetadata, value: string): Promise<SecretRecord> {
    const master = await this.#master.getMasterKey();
    const dataKey = randomBytes(32);
    try {
      const partial: SecretRecord = { ...meta, algorithm: ALG, masterKeyId: await this.#master.keyId(), wrappedKey: '', ciphertext: '' };
      partial.wrappedKey = wrap(dataKey, master, keyAad(partial));
      partial.ciphertext = seal(Buffer.from(value, 'utf8'), dataKey, valueAad(partial));
      return partial;
    } finally {
      master.fill(0);
      dataKey.fill(0);
    }
  }

  async #decrypt(rec: SecretRecord): Promise<string> {
    if (rec.algorithm !== ALG) throw new SecretError('invalid_record', `unsupported algorithm ${rec.algorithm}`);
    const master = await this.#master.getMasterKey();
    let dataKey: Buffer | undefined;
    try {
      dataKey = unwrap(rec.wrappedKey, master, keyAad(rec));
      return open(rec.ciphertext, dataKey, valueAad(rec)).toString('utf8');
    } finally {
      master.fill(0);
      dataKey?.fill(0);
    }
  }
}

// ---------- Crypto helpers ----------

/** AAD for the value: binds it to identity and owner (independent of which master key wraps it). */
function valueAad(rec: Pick<SecretRecord, 'id' | 'userId' | 'kind' | 'version'>): Buffer {
  return Buffer.from(JSON.stringify({ id: rec.id, userId: rec.userId, kind: rec.kind, version: rec.version }), 'utf8');
}

/** AAD for the wrapped data key: identity plus the master key that wrapped it. */
function keyAad(rec: Pick<SecretRecord, 'id' | 'userId' | 'kind' | 'version' | 'masterKeyId'>): Buffer {
  return Buffer.from(JSON.stringify({ id: rec.id, userId: rec.userId, kind: rec.kind, version: rec.version, masterKeyId: rec.masterKeyId }), 'utf8');
}

function seal(plain: Buffer, key: Buffer, a: Buffer): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALG, key, nonce);
  cipher.setAAD(a);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([nonce, ct, cipher.getAuthTag()]).toString('base64');
}

function open(b64: string, key: Buffer, a: Buffer): Buffer {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < NONCE_BYTES + TAG_BYTES) throw new SecretError('invalid_record', 'ciphertext too short');
  const nonce = buf.subarray(0, NONCE_BYTES);
  const tag = buf.subarray(buf.length - TAG_BYTES);
  const ct = buf.subarray(NONCE_BYTES, buf.length - TAG_BYTES);
  const decipher = createDecipheriv(ALG, key, nonce);
  decipher.setAAD(a);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new SecretError('integrity_failure', 'authentication failed: wrong key or tampered data');
  }
}

const wrap = (dataKey: Buffer, master: Buffer, a: Buffer): string => seal(dataKey, master, a);
const unwrap = (wrapped: string, master: Buffer, a: Buffer): Buffer => open(wrapped, master, a);

function metaOf(rec: SecretRecord): SecretMetadata {
  return { id: rec.id, userId: rec.userId, kind: rec.kind, label: rec.label, version: rec.version, createdAt: rec.createdAt, updatedAt: rec.updatedAt };
}

// ---------- Master key providers ----------

/** For tests and short-lived processes. */
export class MemoryMasterKeyProvider implements MasterKeyProvider {
  readonly #key: Buffer;
  readonly #id: string;
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('master key must be 32 bytes');
    this.#key = Buffer.from(key);
    this.#id = `mem:${createHash('sha256').update(this.#key).digest('hex').slice(0, 16)}`;
  }
  async getMasterKey(): Promise<Buffer> { return Buffer.from(this.#key); }
  async keyId(): Promise<string> { return this.#id; }
}

/**
 * Passphrase-derived master key (scrypt, Node defaults N=16384 r=8 p=1).
 * Fallback unlock and headless runs; the keychain provider is the desktop default.
 */
export class PassphraseMasterKeyProvider implements MasterKeyProvider {
  readonly #passphrase: string;
  readonly #salt: Buffer;
  #cached: Buffer | undefined;
  constructor(passphrase: string, salt: Buffer) {
    if (salt.length < 16) throw new Error('salt must be at least 16 bytes');
    this.#passphrase = passphrase;
    this.#salt = Buffer.from(salt);
  }
  async getMasterKey(): Promise<Buffer> {
    if (!this.#cached) {
      this.#cached = (await scrypt(this.#passphrase, this.#salt, 32)) as Buffer;
    }
    return Buffer.from(this.#cached);
  }
  async keyId(): Promise<string> { return `scrypt:${createHash('sha256').update(this.#salt).digest('hex').slice(0, 16)}`; }
}

/**
 * Master key held by the desktop shell's OS keychain (Windows Credential Manager,
 * macOS Keychain). The shell exposes it over local IPC; this provider is the client.
 * Wired up in P1-12.
 */
export interface KeychainClient {
  getOrCreateMasterKey(service: string, account: string): Promise<Buffer>;
}
export class KeychainMasterKeyProvider implements MasterKeyProvider {
  readonly #client: KeychainClient;
  readonly #service: string;
  readonly #account: string;
  constructor(client: KeychainClient, service = 'jarvis', account = 'master-key') {
    this.#client = client;
    this.#service = service;
    this.#account = account;
  }
  async getMasterKey(): Promise<Buffer> { return this.#client.getOrCreateMasterKey(this.#service, this.#account); }
  async keyId(): Promise<string> { return `keychain:${this.#service}/${this.#account}`; }
}

// ---------- Repositories ----------

export class MemorySecretRepository implements SecretRepository {
  readonly records = new Map<string, SecretRecord>();
  async insert(r: SecretRecord) { this.records.set(r.id, { ...r }); }
  async update(r: SecretRecord) { this.records.set(r.id, { ...r }); }
  async get(id: string) { const r = this.records.get(id); return r ? { ...r } : undefined; }
  async delete(id: string) { this.records.delete(id); }
  async listByUser(userId: string) { return [...this.records.values()].filter((r) => r.userId === userId).map((r) => ({ ...r })); }
  async listAll() { return [...this.records.values()].map((r) => ({ ...r })); }
}
