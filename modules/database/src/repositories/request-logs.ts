import type { RoutingRecord, RoutingRecorder, SpendEntry, SpendFilter, SpendLedger } from '@jarvis/ai-provider-manager';
import type { Queryable } from '../queryable.ts';

/**
 * provider_request_logs is both the routing history (spec 5.12) and the spend
 * ledger (5.7): one row per routed request, priced when the model has pricing.
 */
export class RequestLogRepository {
  async insertRouting(q: Queryable, rec: RoutingRecord, extra: { projectId?: string; workflowId?: string; agentId?: string } = {}): Promise<string> {
    const r = await q.query<{ id: string }>(
      `INSERT INTO provider_request_logs
         (user_id, request_id, workspace_id, project_id, workflow_id, agent_id, mode, outcome, connection_id, provider_id, model_id,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, latency_ms, attempts, skipped, excluded, selection_reason, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
      [
        rec.userId, rec.requestId, rec.workspaceId, extra.projectId ?? null, extra.workflowId ?? null, extra.agentId ?? null,
        rec.mode, rec.outcome, rec.connectionId ?? null, rec.providerId ?? null, rec.modelId ?? null,
        rec.usage?.inputTokens ?? null, rec.usage?.outputTokens ?? null, rec.usage?.cacheReadTokens ?? null, rec.usage?.cacheWriteTokens ?? null,
        rec.latencyMs, JSON.stringify(rec.attempts), JSON.stringify(rec.skipped), JSON.stringify(rec.excluded), rec.selectionReason, rec.recordedAt,
      ],
    );
    return r.rows[0]!.id;
  }

  async priceRequest(q: Queryable, requestId: string, costUsd: number, priced: boolean): Promise<void> {
    await q.query('UPDATE provider_request_logs SET cost_usd = $2, priced = $3 WHERE request_id = $1', [requestId, costUsd, priced]);
  }

  async sumSpend(q: Queryable, f: SpendFilter): Promise<number> {
    const clauses = ['user_id = $1', 'created_at >= $2', 'cost_usd IS NOT NULL'];
    const params: unknown[] = [f.userId, f.since];
    const add = (col: string, v: string | undefined) => { if (v) { params.push(v); clauses.push(`${col} = $${params.length}`); } };
    add('workspace_id', f.workspaceId);
    add('project_id', f.projectId);
    add('workflow_id', f.workflowId);
    add('agent_id', f.agentId);
    add('provider_id', f.providerId);
    const r = await q.query<{ total: string | null }>(`SELECT SUM(cost_usd)::text AS total FROM provider_request_logs WHERE ${clauses.join(' AND ')}`, params);
    return Number(r.rows[0]?.total ?? 0);
  }
}

export interface UsageRow {
  providerId: string | null;
  modelId: string | null;
  requests: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpriced: number;
  avgLatencyMs: number;
}

export interface UsageSummary {
  since: string;
  rows: UsageRow[];
  perDay: { day: string; costUsd: number; requests: number }[];
}

/** Spend and health by provider and model since a date, plus a per-day series (P8-09). */
export async function usageSummary(q: Queryable, userId: string, since: Date): Promise<UsageSummary> {
  const rows = await q.query<{ provider_id: string | null; model_id: string | null; requests: string; errors: string; input_tokens: string; output_tokens: string; cost: string; unpriced: string; latency: string }>(
    `SELECT provider_id, model_id, COUNT(*)::text AS requests,
            COUNT(*) FILTER (WHERE outcome <> 'ok')::text AS errors,
            COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
            COALESCE(SUM(output_tokens), 0)::text AS output_tokens,
            COALESCE(SUM(cost_usd), 0)::text AS cost,
            COUNT(*) FILTER (WHERE outcome = 'ok' AND (priced IS NOT TRUE) AND cost_usd IS NULL)::text AS unpriced,
            COALESCE(AVG(latency_ms), 0)::text AS latency
       FROM provider_request_logs WHERE user_id = $1 AND created_at >= $2
      GROUP BY provider_id, model_id ORDER BY SUM(cost_usd) DESC NULLS LAST, COUNT(*) DESC`,
    [userId, since],
  );
  const days = await q.query<{ day: string; cost: string; requests: string }>(
    `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COALESCE(SUM(cost_usd), 0)::text AS cost, COUNT(*)::text AS requests
       FROM provider_request_logs WHERE user_id = $1 AND created_at >= $2 GROUP BY 1 ORDER BY 1`,
    [userId, since],
  );
  return {
    since: since.toISOString(),
    rows: rows.rows.map((r) => ({
      providerId: r.provider_id, modelId: r.model_id, requests: Number(r.requests), errors: Number(r.errors),
      inputTokens: Number(r.input_tokens), outputTokens: Number(r.output_tokens), costUsd: Number(r.cost), unpriced: Number(r.unpriced), avgLatencyMs: Math.round(Number(r.latency)),
    })),
    perDay: days.rows.map((d) => ({ day: d.day, costUsd: Number(d.cost), requests: Number(d.requests) })),
  };
}

/** Adapts the repository to the router's RoutingRecorder port for one user session. */
export function routingRecorderFor(q: Queryable, repo: RequestLogRepository): RoutingRecorder {
  return { record: async (rec) => { await repo.insertRouting(q, rec); } };
}

/** Adapts the repository to the budget manager's SpendLedger port. */
export function spendLedgerFor(q: Queryable, repo: RequestLogRepository): SpendLedger {
  return {
    add: async (e: SpendEntry) => {
      // The routing record was inserted first (same request_id); pricing is applied to it.
      await repo.priceRequest(q, e.requestId ?? '', e.costUsd, e.priced ?? true);
    },
    sum: (f) => repo.sumSpend(q, f),
  };
}
