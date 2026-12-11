import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseCatalogSeed, seedCatalog } from '../src/seed-catalog.ts';
import type { Queryable } from '../src/queryable.ts';

const seedPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'infrastructure', 'database', 'seed', 'provider-catalog.json');

describe('provider catalog seed', () => {
  it('the checked-in seed file parses and every entry has a policy reference', async () => {
    const entries = parseCatalogSeed(await readFile(seedPath, 'utf8'));
    assert.ok(entries.length >= 10);
    for (const e of entries) assert.ok(e.policyReference, `${e.providerId} has no policyReference`);
    const byId = new Map(entries.map((e) => [e.providerId, e]));
    assert.equal(byId.get('google-gemini')!.sameProviderAccountFallback, 'prohibited');
    assert.equal(byId.get('anthropic')!.adapter, 'anthropic');
    assert.equal(byId.get('llamacpp')!.sameProviderAccountFallback, 'allowed');
    for (const id of ['anthropic', 'google-gemini', 'openai', 'llamacpp']) assert.ok(byId.has(id), id);
  });

  it('rejects unknown adapters, bad fallback values, duplicates, and allowed-without-reference', () => {
    const base = { providerId: 'x', displayName: 'X', adapter: 'anthropic', sameProviderAccountFallback: 'prohibited', policyReference: 'r' };
    assert.throws(() => parseCatalogSeed(JSON.stringify({ providers: [{ ...base, adapter: 'nope' }] })), /unknown adapter/);
    assert.throws(() => parseCatalogSeed(JSON.stringify({ providers: [{ ...base, sameProviderAccountFallback: 'maybe' }] })), /prohibited\|allowed/);
    assert.throws(() => parseCatalogSeed(JSON.stringify({ providers: [base, base] })), /duplicate/);
    assert.throws(() => parseCatalogSeed(JSON.stringify({ providers: [{ ...base, sameProviderAccountFallback: 'allowed', policyReference: undefined }] })), /ADR-0002/);
  });

  it('upserts each entry with ON CONFLICT so re-seeding is idempotent', async () => {
    const sql: string[] = [];
    const params: unknown[][] = [];
    const q: Queryable = { async query(text: string, values?: unknown[]) { sql.push(text); params.push(values ?? []); return { rows: [], rowCount: 0 } as any; } };
    const n = await seedCatalog(q, parseCatalogSeed(JSON.stringify({ providers: [
      { providerId: 'a', displayName: 'A', adapter: 'anthropic', sameProviderAccountFallback: 'prohibited', policyReference: 'r', metadata: { k: 1 } },
    ] })));
    assert.equal(n, 1);
    assert.match(sql[0]!, /ON CONFLICT \(provider_id\) DO UPDATE/);
    assert.deepEqual(params[0]!.slice(0, 3), ['a', 'A', 'anthropic']);
    assert.equal(params[0]![6], '{"k":1}');
  });
});
