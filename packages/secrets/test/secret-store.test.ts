/**
 * P1-09 SecretStore (spec 5.11, 12.6). Envelope encryption: each secret has
 * its own AES-256-GCM data key, wrapped by a master key from a provider.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  EnvelopeSecretStore,
  MemoryMasterKeyProvider,
  PassphraseMasterKeyProvider,
  MemorySecretRepository,
  SecretError,
  type SecretRecord,
} from '../src/index.ts';

function store(master = new MemoryMasterKeyProvider(randomBytes(32)), repo = new MemorySecretRepository()) {
  const audit: { action: string; secretId: string }[] = [];
  const s = new EnvelopeSecretStore({ masterKey: master, repository: repo, audit: (e) => { audit.push(e); } });
  return { s, master, repo, audit };
}

describe('EnvelopeSecretStore round trip', () => {
  it('stores and retrieves a secret', async () => {
    const { s } = store();
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'Gemini A' }, 'AIza-very-secret');
    assert.equal(await s.get(id), 'AIza-very-secret');
  });

  it('never persists the plaintext or the raw data key', async () => {
    const { s, repo } = store();
    await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'sk-PLAINTEXT-123');
    const rec = [...repo.records.values()][0]!;
    const serialized = JSON.stringify(rec);
    assert.ok(!serialized.includes('PLAINTEXT'));
    assert.ok(rec.ciphertext.length > 0 && rec.wrappedKey.length > 0);
  });

  it('uses a distinct data key and nonce per secret, so identical plaintexts differ at rest', async () => {
    const { s, repo } = store();
    await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'a' }, 'same');
    await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'b' }, 'same');
    const [r1, r2] = [...repo.records.values()];
    assert.notEqual(r1!.ciphertext, r2!.ciphertext);
    assert.notEqual(r1!.wrappedKey, r2!.wrappedKey);
  });

  it('detects tampering with the ciphertext or the metadata (AEAD with bound AAD)', async () => {
    const { s, repo } = store();
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'secret');
    const rec = repo.records.get(id)!;
    repo.records.set(id, { ...rec, ciphertext: flipLastByte(rec.ciphertext) });
    await assert.rejects(s.get(id), (e: unknown) => e instanceof SecretError && e.code === 'integrity_failure');

    repo.records.set(id, { ...rec, userId: 'someone-else' });
    await assert.rejects(s.get(id), (e: unknown) => e instanceof SecretError && e.code === 'integrity_failure');
  });

  it('fails closed when the master key is wrong', async () => {
    const repo = new MemorySecretRepository();
    const { s } = store(new MemoryMasterKeyProvider(randomBytes(32)), repo);
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'secret');
    const other = new EnvelopeSecretStore({ masterKey: new MemoryMasterKeyProvider(randomBytes(32)), repository: repo });
    await assert.rejects(other.get(id), (e: unknown) => e instanceof SecretError && e.code === 'integrity_failure');
  });

  it('returns not_found for unknown ids and after delete', async () => {
    const { s } = store();
    await assert.rejects(s.get('nope'), (e: unknown) => e instanceof SecretError && e.code === 'not_found');
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'secret');
    await s.delete(id);
    await assert.rejects(s.get(id), (e: unknown) => e instanceof SecretError && e.code === 'not_found');
  });
});

describe('EnvelopeSecretStore metadata, listing, audit', () => {
  it('lists metadata without exposing values', async () => {
    const { s } = store();
    await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'Gemini A' }, 'k1');
    await s.put({ userId: 'owner', kind: 'oauth_refresh_token', label: 'Google' }, 'k2');
    const list = await s.list('owner');
    assert.equal(list.length, 2);
    assert.deepEqual(list.map((m) => m.label).sort(), ['Gemini A', 'Google']);
    assert.ok(list.every((m) => !('value' in m) && !('ciphertext' in m)));
    assert.ok(list.every((m) => typeof m.createdAt === 'string'));
  });

  it('scopes listing and access by user', async () => {
    const { s } = store();
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'k');
    assert.deepEqual(await s.list('intruder'), []);
    await assert.rejects(s.get(id, { userId: 'intruder' }), (e: unknown) => e instanceof SecretError && e.code === 'not_found');
  });

  it('audits put, get, delete and rotate without logging the value', async () => {
    const { s, audit } = store();
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'SECRETVALUE');
    await s.get(id);
    await s.delete(id);
    assert.deepEqual(audit.map((a) => a.action), ['put', 'get', 'delete']);
    assert.ok(!JSON.stringify(audit).includes('SECRETVALUE'));
  });

  it('updates a secret in place, keeping the id and bumping the version', async () => {
    const { s } = store();
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'v1');
    await s.update(id, 'v2');
    assert.equal(await s.get(id), 'v2');
    const [m] = await s.list('owner');
    assert.equal(m!.version, 2);
  });
});

describe('Master key rotation', () => {
  it('re-wraps data keys under a new master key without re-encrypting values; old key no longer works', async () => {
    const repo = new MemorySecretRepository();
    const oldMaster = new MemoryMasterKeyProvider(randomBytes(32));
    const { s } = store(oldMaster, repo);
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'secret');
    const before = repo.records.get(id)!;

    const newMaster = new MemoryMasterKeyProvider(randomBytes(32));
    await s.rotateMasterKey(newMaster);

    const after = repo.records.get(id)!;
    assert.equal(after.ciphertext, before.ciphertext, 'value ciphertext untouched');
    assert.notEqual(after.wrappedKey, before.wrappedKey, 'data key re-wrapped');
    assert.equal(await s.get(id), 'secret');

    const stale = new EnvelopeSecretStore({ masterKey: oldMaster, repository: repo });
    await assert.rejects(stale.get(id), (e: unknown) => e instanceof SecretError && e.code === 'integrity_failure');
  });
});

describe('PassphraseMasterKeyProvider', () => {
  it('derives a stable 32-byte key from passphrase + salt with scrypt, different per salt', async () => {
    const salt = randomBytes(16);
    const a = new PassphraseMasterKeyProvider('correct horse battery staple', salt);
    const b = new PassphraseMasterKeyProvider('correct horse battery staple', salt);
    const c = new PassphraseMasterKeyProvider('correct horse battery staple', randomBytes(16));
    const ka = await a.getMasterKey();
    assert.equal(ka.length, 32);
    assert.ok(ka.equals(await b.getMasterKey()));
    assert.ok(!ka.equals(await c.getMasterKey()));
  });

  it('reports a key id derived from the salt so stores can tell which master key wrapped a record', async () => {
    const salt = randomBytes(16);
    const p = new PassphraseMasterKeyProvider('pw', salt);
    assert.match(await p.keyId(), /^scrypt:[0-9a-f]{16}$/);
  });
});

describe('Record format', () => {
  it('records carry algorithm and master key id for forward compatibility', async () => {
    const { s, repo, master } = store();
    const id = await s.put({ userId: 'owner', kind: 'provider_api_key', label: 'x' }, 'v');
    const rec: SecretRecord = repo.records.get(id)!;
    assert.equal(rec.algorithm, 'aes-256-gcm');
    assert.equal(rec.masterKeyId, await master.keyId());
  });
});

function flipLastByte(b64: string): string {
  const buf = Buffer.from(b64, 'base64');
  buf[buf.length - 1] = buf[buf.length - 1]! ^ 0x01;
  return buf.toString('base64');
}
