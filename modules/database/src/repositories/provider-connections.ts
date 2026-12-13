import type { BillingClass, ConnectionAssignment, ConnectionType, Locality, ModelInfo, ProviderConnection } from '@jarvis/contracts';
import type { ModelPricing, RegistryModel } from '@jarvis/ai-provider-manager';
import type { Queryable } from '../queryable.ts';

export interface NewConnection {
  providerId: string;
  label: string;
  connectionType: ConnectionType;
  locality: Locality;
  billing: BillingClass;
  baseUrl?: string;
  priority?: number;
}

interface ConnectionRow {
  id: string;
  provider_id: string;
  label: string;
  connection_type: ConnectionType;
  locality: Locality;
  billing: BillingClass;
  base_url: string | null;
  enabled: boolean;
  priority: number;
  healthy: boolean;
  quota_exhausted: boolean;
  quota_reset_at: Date | null;
  preferred_model_id: string | null;
}

interface ModelRow { connection_id: string; model_id: string; capabilities: string[]; verified_capabilities: string[]; context_window: number; status: string; discovered_at: Date; validated_at: Date | null; last_error: string | null; pricing: ModelPricing | null }
interface AssignmentRow { connection_id: string; workspace_id: string | null; purpose: string | null }

/** Reads/writes provider_connections and joins models + assignments into the router's ProviderConnection shape. */
export class ProviderConnectionRepository {
  async create(q: Queryable, userId: string, c: NewConnection): Promise<string> {
    const r = await q.query<{ id: string }>(
      `INSERT INTO provider_connections (user_id, provider_id, label, connection_type, locality, billing, base_url, priority)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [userId, c.providerId, c.label, c.connectionType, c.locality, c.billing, c.baseUrl ?? null, c.priority ?? 100],
    );
    return r.rows[0]!.id;
  }

  async setEnabled(q: Queryable, id: string, enabled: boolean): Promise<void> {
    await q.query('UPDATE provider_connections SET enabled = $2 WHERE id = $1', [id, enabled]);
  }

  async setPriority(q: Queryable, id: string, priority: number): Promise<void> {
    await q.query('UPDATE provider_connections SET priority = $2 WHERE id = $1', [id, priority]);
  }

  async rename(q: Queryable, id: string, label: string): Promise<void> {
    await q.query('UPDATE provider_connections SET label = $2 WHERE id = $1', [id, label]);
  }

  async delete(q: Queryable, id: string): Promise<void> {
    await q.query('DELETE FROM provider_connections WHERE id = $1', [id]);
  }

  async recordHealth(q: Queryable, id: string, h: { healthy: boolean; error?: string }): Promise<void> {
    await q.query(
      'UPDATE provider_connections SET healthy = $2, last_error = $3, last_validated_at = now() WHERE id = $1',
      [id, h.healthy, h.error ?? null],
    );
  }

  async recordQuota(q: Queryable, id: string, exhausted: boolean, resetAt?: Date): Promise<void> {
    await q.query('UPDATE provider_connections SET quota_exhausted = $2, quota_reset_at = $3 WHERE id = $1', [id, exhausted, resetAt ?? null]);
  }

  async touchUsed(q: Queryable, id: string): Promise<void> {
    await q.query('UPDATE provider_connections SET last_used_at = now() WHERE id = $1', [id]);
  }

  async replaceModels(q: Queryable, userId: string, connectionId: string, models: readonly ModelInfo[]): Promise<void> {
    await q.query('DELETE FROM provider_models WHERE connection_id = $1', [connectionId]);
    for (const m of models) {
      await q.query(
        `INSERT INTO provider_models (user_id, connection_id, model_id, capabilities, context_window, status)
         VALUES ($1, $2, $3, $4, $5, 'unverified')`,
        [userId, connectionId, m.modelId, [...m.capabilities], m.contextWindow],
      );
    }
  }

  /** Persist a registry refresh result: upsert by (connection, model), keep pricing the user may have set. */
  async saveRegistry(q: Queryable, userId: string, connectionId: string, models: readonly RegistryModel[]): Promise<void> {
    for (const m of models) {
      await q.query(
        `INSERT INTO provider_models (user_id, connection_id, model_id, capabilities, verified_capabilities, context_window, status, discovered_at, validated_at, last_error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (connection_id, model_id) DO UPDATE SET
           capabilities = EXCLUDED.capabilities,
           verified_capabilities = EXCLUDED.verified_capabilities,
           context_window = EXCLUDED.context_window,
           status = EXCLUDED.status,
           validated_at = COALESCE(EXCLUDED.validated_at, provider_models.validated_at),
           last_error = EXCLUDED.last_error`,
        [userId, connectionId, m.modelId, [...m.capabilities], [...m.verified], m.contextWindow, m.status, m.discoveredAt, m.validatedAt ?? null, m.lastError ?? null],
      );
    }
  }

  async registry(q: Queryable, connectionId: string): Promise<RegistryModel[]> {
    const r = await q.query<ModelRow>(
      'SELECT connection_id, model_id, capabilities, verified_capabilities, context_window, status, discovered_at, validated_at, last_error, pricing FROM provider_models WHERE connection_id = $1',
      [connectionId],
    );
    return r.rows.map((m) => ({
      modelId: m.model_id,
      capabilities: m.capabilities as ModelInfo['capabilities'],
      verified: m.verified_capabilities as ModelInfo['capabilities'],
      contextWindow: m.context_window,
      status: m.status as RegistryModel['status'],
      discoveredAt: m.discovered_at.toISOString(),
      ...(m.validated_at ? { validatedAt: m.validated_at.toISOString() } : {}),
      ...(m.last_error ? { lastError: m.last_error } : {}),
    }));
  }

  async setPricing(q: Queryable, connectionId: string, modelId: string, pricing: ModelPricing | null): Promise<void> {
    await q.query('UPDATE provider_models SET pricing = $3::jsonb WHERE connection_id = $1 AND model_id = $2', [connectionId, modelId, pricing ? JSON.stringify(pricing) : null]);
  }

  /** Pricing by model id for the current user (spec 5.7 cost estimation). */
  async pricing(q: Queryable): Promise<Map<string, ModelPricing>> {
    const r = await q.query<{ model_id: string; pricing: ModelPricing }>('SELECT model_id, pricing FROM provider_models WHERE pricing IS NOT NULL');
    return new Map(r.rows.map((x) => [x.model_id, x.pricing]));
  }

  async setAssignment(q: Queryable, userId: string, connectionId: string, a: ConnectionAssignment | null): Promise<void> {
    await q.query('DELETE FROM provider_connection_assignments WHERE connection_id = $1', [connectionId]);
    if (!a) return;
    for (const ws of a.workspaceIds ?? []) {
      await q.query('INSERT INTO provider_connection_assignments (connection_id, user_id, workspace_id) VALUES ($1, $2, $3)', [connectionId, userId, ws]);
    }
    for (const p of a.purposes ?? []) {
      await q.query('INSERT INTO provider_connection_assignments (connection_id, user_id, purpose) VALUES ($1, $2, $3)', [connectionId, userId, p]);
    }
  }

  /** Everything the router needs, for the current user (RLS scopes it). */
  /** The default model Auto uses on this connection; null clears it. */
  async setPreferredModel(q: Queryable, connectionId: string, modelId: string | null): Promise<void> {
    await q.query('UPDATE provider_connections SET preferred_model_id = $2 WHERE id = $1', [connectionId, modelId]);
  }

  async listForRouting(q: Queryable): Promise<ProviderConnection[]> {
    const conns = await q.query<ConnectionRow>(
      `SELECT id, provider_id, label, connection_type, locality, billing, base_url, enabled, priority, healthy, quota_exhausted, quota_reset_at, preferred_model_id
       FROM provider_connections ORDER BY priority, created_at`,
    );
    if (conns.rows.length === 0) return [];
    const models = await q.query<ModelRow>("SELECT connection_id, model_id, capabilities, verified_capabilities, context_window, status, discovered_at, validated_at, last_error, pricing FROM provider_models WHERE status <> 'missing'");
    const assigns = await q.query<AssignmentRow>('SELECT connection_id, workspace_id, purpose FROM provider_connection_assignments');

    const modelsBy = groupBy(models.rows, (m) => m.connection_id);
    const assignBy = groupBy(assigns.rows, (a) => a.connection_id);
    const now = Date.now();

    return conns.rows.map((r) => {
      const a = assignBy.get(r.id) ?? [];
      const workspaceIds = a.map((x) => x.workspace_id).filter((x): x is string => !!x);
      const purposes = a.map((x) => x.purpose).filter((x): x is string => !!x);
      const assignment: ConnectionAssignment | null = a.length === 0 ? null : {
        ...(workspaceIds.length ? { workspaceIds } : {}),
        ...(purposes.length ? { purposes } : {}),
      };
      // Quota flags expire automatically once the reset time has passed.
      const quotaExhausted = r.quota_exhausted && (!r.quota_reset_at || r.quota_reset_at.getTime() > now);
      return {
        id: r.id,
        providerId: r.provider_id,
        label: r.label,
        connectionType: r.connection_type,
        locality: r.locality,
        billing: r.billing,
        enabled: r.enabled,
        healthy: r.healthy,
        quotaExhausted,
        priority: r.priority,
        assignment,
        ...(r.preferred_model_id ? { preferredModelId: r.preferred_model_id } : {}),
        models: (modelsBy.get(r.id) ?? []).map((m) => ({
          modelId: m.model_id,
          capabilities: (m.status === 'active' && m.verified_capabilities.length > 0 ? m.verified_capabilities : m.capabilities) as ModelInfo['capabilities'],
          contextWindow: m.context_window,
        })),
      };
    });
  }
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const arr = m.get(k);
    if (arr) arr.push(r); else m.set(k, [r]);
  }
  return m;
}
