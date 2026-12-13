/**
 * Seed / refresh provider_catalog from infrastructure/database/seed/provider-catalog.json.
 * Idempotent upsert; runs after migrations. Never deletes rows (connections reference them).
 */
import { readFile } from 'node:fs/promises';
import type { Queryable } from './queryable.ts';

export interface CatalogSeedEntry {
  providerId: string;
  displayName: string;
  adapter: 'anthropic' | 'gemini' | 'openai_compatible' | 'claude_code';
  defaultBaseUrl?: string;
  sameProviderAccountFallback: 'prohibited' | 'allowed';
  policyReference?: string;
  metadata?: Record<string, unknown>;
}

const ADAPTERS = new Set(['anthropic', 'gemini', 'openai_compatible', 'claude_code']);

export function parseCatalogSeed(json: string): CatalogSeedEntry[] {
  const doc = JSON.parse(json) as { providers?: unknown };
  if (!Array.isArray(doc.providers)) throw new Error('catalog seed: "providers" must be an array');
  const seen = new Set<string>();
  return doc.providers.map((raw, i) => {
    const p = raw as Partial<CatalogSeedEntry>;
    if (!p.providerId || !p.displayName || !p.adapter) throw new Error(`catalog seed: entry ${i} missing providerId/displayName/adapter`);
    if (!ADAPTERS.has(p.adapter)) throw new Error(`catalog seed: ${p.providerId} has unknown adapter ${p.adapter}`);
    if (p.sameProviderAccountFallback !== 'prohibited' && p.sameProviderAccountFallback !== 'allowed') throw new Error(`catalog seed: ${p.providerId} sameProviderAccountFallback must be prohibited|allowed`);
    if (p.sameProviderAccountFallback === 'allowed' && !p.policyReference) throw new Error(`catalog seed: ${p.providerId} allows same-provider fallback but has no policyReference (ADR-0002)`);
    if (seen.has(p.providerId)) throw new Error(`catalog seed: duplicate providerId ${p.providerId}`);
    seen.add(p.providerId);
    const entry: CatalogSeedEntry = {
      providerId: p.providerId,
      displayName: p.displayName,
      adapter: p.adapter,
      sameProviderAccountFallback: p.sameProviderAccountFallback,
      metadata: p.metadata ?? {},
    };
    if (p.defaultBaseUrl) entry.defaultBaseUrl = p.defaultBaseUrl;
    if (p.policyReference) entry.policyReference = p.policyReference;
    return entry;
  });
}

export async function seedCatalog(q: Queryable, entries: readonly CatalogSeedEntry[]): Promise<number> {
  for (const e of entries) {
    await q.query(
      `INSERT INTO provider_catalog (provider_id, display_name, adapter, default_base_url, same_provider_account_fallback, policy_reference, metadata, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())
       ON CONFLICT (provider_id) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         adapter = EXCLUDED.adapter,
         default_base_url = EXCLUDED.default_base_url,
         same_provider_account_fallback = EXCLUDED.same_provider_account_fallback,
         policy_reference = EXCLUDED.policy_reference,
         metadata = EXCLUDED.metadata,
         updated_at = now()`,
      [e.providerId, e.displayName, e.adapter, e.defaultBaseUrl ?? null, e.sameProviderAccountFallback, e.policyReference ?? null, JSON.stringify(e.metadata ?? {})],
    );
  }
  return entries.length;
}

export async function seedCatalogFromFile(q: Queryable, path: string): Promise<number> {
  return seedCatalog(q, parseCatalogSeed(await readFile(path, 'utf8')));
}
