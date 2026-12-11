import { refreshRegistry } from '@jarvis/ai-provider-manager';
import type { BillingClass, ConnectionAssignment, ConnectionType, Locality, ProviderConnection } from '@jarvis/contracts';
import { LOCAL_LOCALITIES, ProviderError } from '@jarvis/contracts';
import { usageSummary } from '@jarvis/database';
import { expect, HttpError, optionalString, requireString, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

const CONNECTION_TYPES: ConnectionType[] = ['api', 'oauth_product', 'developer_tool', 'local_endpoint'];
const LOCALITIES: Locality[] = ['local_machine', 'private_lan', 'user_remote_server', 'third_party_hosted', 'cloud_provider'];
const BILLING: BillingClass[] = ['free', 'paid', 'self_hosted'];

/** Build the adapter for a connection with its credential resolved just-in-time. Never returns the key. */
export async function adapterFor(s: Services, userId: string, c: ProviderConnection) {
  const catalog = await s.store.catalog();
  const entry = catalog.get(c.providerId);
  if (!entry) throw new HttpError(500, 'unknown_provider', `provider ${c.providerId} not in catalog`);
  const apiKey = await s.store.credential(userId, c.id);
  const baseUrl = (await s.store.baseUrl(userId, c.id)) ?? entry.defaultBaseUrl;
  return s.adapters.create(c, { adapter: entry.adapter, ...(apiKey ? { apiKey } : {}), ...(baseUrl ? { baseUrl } : {}) });
}

/** Public view of a connection: no credentials, ever. */
function publicView(c: ProviderConnection) {
  return { ...c };
}

export function registerProviders(app: App, s: Services): void {
  app.get('/api/v1/providers/catalog', async () => [...(await s.store.catalog()).values()].map(({ providerId, displayName, sameProviderAccountFallback, policyReference, adapter, defaultBaseUrl }) => ({ providerId, displayName, sameProviderAccountFallback, policyReference, adapter, defaultBaseUrl })));

  /** P8-09: spend, errors and latency by provider and model, the spending limits, and connection health. */
  app.get('/api/v1/providers/usage', async (ctx) => {
    const uid = await ownerId(s);
    const db = s.db;
    const budgetLimits = s.budgetLimits;
    if (!db || !budgetLimits) throw new HttpError(503, 'usage_unavailable', 'Usage needs the database.');
    const days = Math.min(365, Math.max(1, Number(ctx.query.get('days') ?? 30) || 30));
    const since = new Date(Date.now() - days * 86_400_000);
    const [summary, limits, conns] = await Promise.all([
      db.withUser({ userId: uid }, (tx) => usageSummary(tx, uid, since)),
      budgetLimits(uid),
      s.store.connections(uid),
    ]);
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const thisMonth = await db.withUser({ userId: uid }, (tx) => usageSummary(tx, uid, monthStart));
    const monthCost = thisMonth.rows.reduce((a, r) => a + r.costUsd, 0);
    const today = thisMonth.perDay.at(-1)?.day === new Date().toISOString().slice(0, 10) ? thisMonth.perDay.at(-1)!.costUsd : 0;
    return {
      days,
      ...summary,
      totals: {
        requests: summary.rows.reduce((a, r) => a + r.requests, 0),
        errors: summary.rows.reduce((a, r) => a + r.errors, 0),
        costUsd: summary.rows.reduce((a, r) => a + r.costUsd, 0),
        unpriced: summary.rows.reduce((a, r) => a + r.unpriced, 0),
      },
      limits: { ...limits, monthSpentUsd: monthCost, todaySpentUsd: today },
      connections: conns.map((c) => ({ id: c.id, label: c.label, providerId: c.providerId, enabled: c.enabled, healthy: c.healthy, quotaExhausted: c.quotaExhausted })),
    };
  });

  app.get('/api/v1/providers/connections', async () => (await s.store.connections(await ownerId(s))).map(publicView));

  app.post('/api/v1/providers/connections', async (ctx, res) => {
    const uid = await ownerId(s);
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const providerId = requireString(b['providerId'], 'providerId');
    const catalog = await s.store.catalog();
    const entry = catalog.get(providerId);
    expect(!!entry, `unknown providerId ${providerId}`);
    const connectionType = requireString(b['connectionType'], 'connectionType') as ConnectionType;
    expect(CONNECTION_TYPES.includes(connectionType), 'invalid connectionType');
    const locality = requireString(b['locality'], 'locality') as Locality;
    expect(LOCALITIES.includes(locality), 'invalid locality');
    const billing = requireString(b['billing'], 'billing') as BillingClass;
    expect(BILLING.includes(billing), 'invalid billing');
    // Spec 5.8: a cloud-hosted service is never "local" just because it is OpenAI-compatible.
    expect(connectionType !== 'local_endpoint' || LOCAL_LOCALITIES.includes(locality) || locality === 'third_party_hosted', 'local_endpoint must declare where it runs');
    expect(!(billing === 'self_hosted' && !LOCAL_LOCALITIES.includes(locality)), 'self_hosted billing requires a local locality');
    const apiKey = optionalString(b['apiKey'], 'apiKey');
    expect(connectionType !== 'api' || !!apiKey, 'api connections need an apiKey');

    const id = await s.store.createConnection(
      uid,
      { providerId, label: requireString(b['label'], 'label'), connectionType, locality, billing, ...(optionalString(b['baseUrl'], 'baseUrl') ? { baseUrl: b['baseUrl'] as string } : {}), ...(typeof b['priority'] === 'number' ? { priority: b['priority'] } : {}) },
      apiKey ? { kind: 'provider_api_key', value: apiKey } : undefined,
    );
    res.status(201);
    return { id };
  });

  app.patch('/api/v1/providers/connections/:id', async (ctx) => {
    const uid = await ownerId(s);
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const patch: Parameters<typeof s.store.updateConnection>[2] = {};
    if (b['enabled'] !== undefined) { expect(typeof b['enabled'] === 'boolean', 'enabled must be boolean'); patch.enabled = b['enabled'] as boolean; }
    if (b['priority'] !== undefined) { expect(typeof b['priority'] === 'number', 'priority must be a number'); patch.priority = b['priority'] as number; }
    if (b['label'] !== undefined) patch.label = requireString(b['label'], 'label');
    if (b['assignment'] !== undefined) {
      const a = b['assignment'];
      if (a === null) patch.assignment = null;
      else {
        expect(typeof a === 'object', 'assignment must be an object or null');
        const o = a as Record<string, unknown>;
        const assignment: ConnectionAssignment = {};
        if (o['workspaceIds'] !== undefined) { expect(Array.isArray(o['workspaceIds']), 'workspaceIds must be an array'); assignment.workspaceIds = (o['workspaceIds'] as unknown[]).map((x) => requireString(x, 'workspaceId')); }
        if (o['purposes'] !== undefined) { expect(Array.isArray(o['purposes']), 'purposes must be an array'); assignment.purposes = (o['purposes'] as unknown[]).map((x) => requireString(x, 'purpose')); }
        patch.assignment = assignment;
      }
    }
    if (b['preferredModelId'] !== undefined) {
      if (b['preferredModelId'] === null) patch.preferredModelId = null;
      else {
        const modelId = requireString(b['preferredModelId'], 'preferredModelId');
        const current = (await s.store.connections(uid)).find((x) => x.id === ctx.params['id']);
        expect(!!current?.models.some((m) => m.modelId === modelId), `this connection has no model named ${modelId}`);
        patch.preferredModelId = modelId;
      }
    }
    await s.store.updateConnection(uid, ctx.params['id']!, patch);
    const c = (await s.store.connections(uid)).find((x) => x.id === ctx.params['id']);
    if (!c) throw new HttpError(404, 'not_found');
    return publicView(c);
  });

  app.delete('/api/v1/providers/connections/:id', async (ctx) => {
    await s.store.deleteConnection(await ownerId(s), ctx.params['id']!);
  });

  /** Validate credentials, discover models, probe capabilities (spec 5.4/5.5), persist health + registry. */
  app.post('/api/v1/providers/connections/:id/validate', async (ctx) => {
    const uid = await ownerId(s);
    const c = (await s.store.connections(uid)).find((x) => x.id === ctx.params['id']);
    if (!c) throw new HttpError(404, 'not_found');
    const adapter = await adapterFor(s, uid, c);
    const health = await adapter.validateConnection();
    await s.store.recordHealth(uid, c.id, { healthy: health.ok, ...(!health.ok && health.message ? { error: health.message } : {}) });
    if (!health.ok) return { health, models: [] };
    const body = (ctx.body ?? {}) as { probe?: 'none' | 'new' | 'all'; maxProbes?: number };
    const previous = await s.store.registry(uid, c.id);
    const result = await refreshRegistry(adapter, previous, { probe: body.probe ?? 'new', maxProbes: body.maxProbes ?? 3 });
    await s.store.saveRegistry(uid, c.id, result.models);
    // Reachable is not the same as usable: listing models works on an
    // account with no API credit, chatting does not. One-token chat check.
    // `probe: 'none'` is the quick, automatic check: it must never generate (that would wake a local model).
    const chatModel = body.probe === 'none' ? undefined : result.models.find((m) => m.status !== 'missing' && m.capabilities.includes('text'));
    if (chatModel) {
      try {
        await adapter.generate({ modelId: chatModel.modelId, messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }], maxOutputTokens: 1 });
      } catch (e) {
        const classification = e instanceof ProviderError ? e.classification : adapter.classifyError(e);
        const detail = e instanceof Error ? e.message : String(e);
        const failed = { ok: false, checkedAt: new Date().toISOString(), error: classification, message: `Connected, but chatting with ${chatModel.modelId} failed (${classification}): ${detail}` };
        await s.store.recordHealth(uid, c.id, { healthy: false, error: failed.message });
        return { health: failed, models: result.models, probed: result.probed, errors: result.errors };
      }
    }
    return { health, models: result.models, probed: result.probed, errors: result.errors };
  });

  /** Spec 5.5 cost information: set or clear per-model pricing used for budget estimates. */
  app.put('/api/v1/providers/connections/:id/models/:modelId/pricing', async (ctx) => {
    const uid = await ownerId(s);
    const c = (await s.store.connections(uid)).find((x) => x.id === ctx.params['id']);
    if (!c) throw new HttpError(404, 'not_found');
    const body = (ctx.body ?? {}) as { inputPerMTok?: number; outputPerMTok?: number; cacheReadPerMTok?: number; cacheWritePerMTok?: number };
    expect(typeof body.inputPerMTok === 'number' && typeof body.outputPerMTok === 'number', 'inputPerMTok and outputPerMTok are required numbers');
    await s.store.setPricing(uid, c.id, ctx.params['modelId']!, {
      inputPerMTok: body.inputPerMTok,
      outputPerMTok: body.outputPerMTok,
      ...(body.cacheReadPerMTok !== undefined ? { cacheReadPerMTok: body.cacheReadPerMTok } : {}),
      ...(body.cacheWritePerMTok !== undefined ? { cacheWritePerMTok: body.cacheWritePerMTok } : {}),
    });
    return { ok: true };
  });

  app.delete('/api/v1/providers/connections/:id/models/:modelId/pricing', async (ctx) => {
    const uid = await ownerId(s);
    const c = (await s.store.connections(uid)).find((x) => x.id === ctx.params['id']);
    if (!c) throw new HttpError(404, 'not_found');
    await s.store.setPricing(uid, c.id, ctx.params['modelId']!, null);
    return { ok: true };
  });

  /** Spec 5.2C "Test model": one small generation on an explicit connection, bypassing routing. */
  app.post('/api/v1/providers/connections/:id/test', async (ctx) => {
    const uid = await ownerId(s);
    const c = (await s.store.connections(uid)).find((x) => x.id === ctx.params['id']);
    if (!c) throw new HttpError(404, 'not_found');
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const modelId = optionalString(b['modelId'], 'modelId') ?? c.models[0]?.modelId;
    expect(!!modelId, 'no model available on this connection; validate first');
    const adapter = await adapterFor(s, uid, c);
    const started = Date.now();
    const r = await adapter.generate({ modelId: modelId!, messages: [{ role: 'user', content: 'Reply with the single word: ready' }], maxOutputTokens: 16, signal: ctx.signal });
    return { modelId, text: r.text, usage: r.usage, latencyMs: Date.now() - started, requestId: r.requestId };
  });
}
