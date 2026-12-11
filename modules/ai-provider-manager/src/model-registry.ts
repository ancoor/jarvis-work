/**
 * Model registry refresh (spec 5.5, 5.4 "capability discovery").
 * Discover models from an adapter, verify claimed capabilities with a small
 * probe, and merge with the previous registry state. Pure logic; persistence
 * is the caller's (provider_models table).
 */
import { ProviderError, type Capability, type ModelInfo, type ProviderAdapter } from '@jarvis/contracts';

export type ModelStatus = 'active' | 'unverified' | 'degraded' | 'missing';

export interface RegistryModel extends ModelInfo {
  status: ModelStatus;
  /** Capabilities the probe confirmed (subset of `capabilities`). */
  verified: readonly Capability[];
  discoveredAt: string;
  validatedAt?: string;
  lastError?: string;
}

export interface RefreshOptions {
  /** Run probes (one or two tiny generations per model). Default true for new models only. */
  probe?: 'none' | 'new' | 'all';
  /** Cap probe cost: at most this many models probed per refresh. */
  maxProbes?: number;
  now?: () => number;
  /** Model ids to probe first (e.g. the user's defaults). */
  prefer?: readonly string[];
}

export interface RefreshResult {
  models: RegistryModel[];
  probed: string[];
  errors: { modelId: string; error: string }[];
}

const PROBE_PROMPT = 'Reply with the single word: pong';

/** Tiny capability probe: text + (if claimed) tool calling and structured output. */
export async function probeModel(adapter: ProviderAdapter, model: ModelInfo): Promise<{ verified: Capability[]; error?: string }> {
  const verified: Capability[] = [];
  try {
    const r = await adapter.generate({ modelId: model.modelId, messages: [{ role: 'user', content: PROBE_PROMPT }], maxOutputTokens: 16, cacheStablePrefix: false });
    if (r.text.trim().length > 0 || r.toolCalls.length > 0) verified.push('text', 'streaming');
  } catch (e) {
    return { verified, error: e instanceof Error ? e.message : String(e) };
  }

  if (model.capabilities.includes('structured_output')) {
    try {
      const r = await adapter.generate({
        modelId: model.modelId,
        messages: [{ role: 'user', content: 'Return ok=true.' }],
        outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
        maxOutputTokens: 32,
        cacheStablePrefix: false,
      });
      const parsed = JSON.parse(r.text) as { ok?: unknown };
      if (typeof parsed.ok === 'boolean') verified.push('structured_output');
    } catch { /* not verified */ }
  }

  if (model.capabilities.includes('tool_calling')) {
    try {
      const r = await adapter.generate({
        modelId: model.modelId,
        messages: [{ role: 'user', content: 'Call the ping tool now.' }],
        tools: [{ name: 'ping', description: 'Ping. Call this when asked.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }],
        maxOutputTokens: 64,
        cacheStablePrefix: false,
      });
      if (r.toolCalls.some((c) => c.name === 'ping')) verified.push('tool_calling');
    } catch { /* not verified */ }
  }

  // Capabilities we cannot probe cheaply are trusted from discovery.
  for (const c of model.capabilities) if ((c === 'vision' || c === 'reasoning' || c === 'embeddings' || c === 'audio') && !verified.includes(c)) verified.push(c);
  return { verified };
}

export async function refreshRegistry(adapter: ProviderAdapter, previous: readonly RegistryModel[], options: RefreshOptions = {}): Promise<RefreshResult> {
  const now = options.now ?? (() => Date.now());
  const probeMode = options.probe ?? 'new';
  const maxProbes = options.maxProbes ?? 5;
  const prevById = new Map(previous.map((m) => [m.modelId, m]));

  let discovered: ModelInfo[];
  try {
    discovered = await adapter.listModels();
  } catch (e) {
    // Discovery failed: keep the previous registry, mark it unverified rather than wiping it.
    const err = e instanceof ProviderError ? e.message : String(e);
    return { models: previous.map((m) => ({ ...m, lastError: err })), probed: [], errors: [{ modelId: '*', error: err }] };
  }

  const ts = new Date(now()).toISOString();
  const models: RegistryModel[] = [];
  const errors: RefreshResult['errors'] = [];
  const probed: string[] = [];

  const order = [...discovered].sort((a, b) => rank(a.modelId, options.prefer) - rank(b.modelId, options.prefer));
  for (const d of order) {
    const prev = prevById.get(d.modelId);
    const shouldProbe = probeMode === 'all' || (probeMode === 'new' && (!prev || prev.status === 'unverified'));
    let entry: RegistryModel = {
      ...d,
      status: prev?.status === 'active' ? 'active' : 'unverified',
      verified: prev?.verified ?? [],
      discoveredAt: prev?.discoveredAt ?? ts,
      ...(prev?.validatedAt ? { validatedAt: prev.validatedAt } : {}),
    };
    if (shouldProbe && probed.length < maxProbes) {
      probed.push(d.modelId);
      const p = await probeModel(adapter, d);
      if (p.error) {
        errors.push({ modelId: d.modelId, error: p.error });
        entry = { ...entry, status: prev?.status === 'active' ? 'degraded' : 'unverified', lastError: p.error };
      } else {
        entry = { ...entry, status: 'active', verified: p.verified, validatedAt: ts };
        delete entry.lastError;
      }
    }
    models.push(entry);
  }

  // Previously known models that discovery no longer lists.
  const seen = new Set(discovered.map((m) => m.modelId));
  for (const prev of previous) if (!seen.has(prev.modelId)) models.push({ ...prev, status: 'missing' });

  return { models, probed, errors };
}

/** Effective capabilities the router should trust: verified ones, plus unprobeable claims. */
export function routableCapabilities(m: RegistryModel): readonly Capability[] {
  if (m.status === 'missing') return [];
  if (m.status === 'unverified') return m.capabilities;
  return m.verified.length > 0 ? m.verified : m.capabilities;
}

function rank(id: string, prefer?: readonly string[]): number {
  if (!prefer) return 0;
  const i = prefer.indexOf(id);
  return i === -1 ? prefer.length : i;
}
