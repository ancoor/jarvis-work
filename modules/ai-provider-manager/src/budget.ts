/**
 * Paid Mode spending controls (spec 5.7). Implements the router's BudgetGate.
 * Storage is behind SpendLedger (Postgres in P1-10); this file is pure logic.
 */
import type { ProviderConnection, RoutingRequest, Usage } from '@jarvis/contracts';
import type { BudgetCheck, BudgetGate } from './router.ts';

export interface ModelPricing {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok?: number;
  cacheWritePerMTok?: number;
}

export interface BudgetLimits {
  maxDailyUsd?: number;
  maxMonthlyUsd?: number;
  perProviderMonthlyUsd?: Record<string, number>;
  perWorkspaceMonthlyUsd?: Record<string, number>;
  /** Lifetime budget per project. */
  perProjectUsd?: Record<string, number>;
  /** Lifetime budget per workflow run. */
  perWorkflowUsd?: Record<string, number>;
  perAgentMonthlyUsd?: Record<string, number>;
  /** Ask before a single request estimated above this. */
  confirmAboveUsd?: number;
}

export interface SpendEntry {
  /** Matches the RoutingRecord.requestId so the ledger can price the routing row. */
  requestId?: string;
  userId: string;
  workspaceId: string;
  projectId?: string;
  workflowId?: string;
  agentId?: string;
  providerId: string;
  connectionId: string;
  modelId: string;
  costUsd: number;
  /** False when the model had no pricing, so the cost is unknown rather than zero. */
  priced?: boolean;
  usage?: Usage;
  at: string;
}

export interface SpendFilter {
  userId: string;
  /** ISO timestamp; entries at or after this. */
  since: string;
  workspaceId?: string;
  projectId?: string;
  workflowId?: string;
  agentId?: string;
  providerId?: string;
}

export interface SpendLedger {
  add(entry: SpendEntry): Promise<void>;
  sum(filter: SpendFilter): Promise<number>;
}

/** Live pricing lookup; a plain Map also satisfies it. */
export interface PricingSource {
  get(modelId: string): ModelPricing | undefined;
}

export interface BudgetManagerOptions {
  ledger: SpendLedger;
  pricing: PricingSource;
  limits: (userId: string) => Promise<BudgetLimits>;
  now?: () => number;
  /** IANA time zone for daily/monthly windows. */
  timeZone?: string;
}

export interface BudgetStatus {
  daily?: { spentUsd: number; limitUsd: number };
  monthly?: { spentUsd: number; limitUsd: number };
}

const EPOCH = '1970-01-01T00:00:00.000Z';

export class BudgetManager implements BudgetGate {
  readonly #ledger: SpendLedger;
  readonly #pricing: PricingSource;
  readonly #limits: (userId: string) => Promise<BudgetLimits>;
  readonly #now: () => number;
  readonly #tz: string;

  constructor(options: BudgetManagerOptions) {
    this.#ledger = options.ledger;
    this.#pricing = options.pricing;
    this.#limits = options.limits;
    this.#now = options.now ?? (() => Date.now());
    this.#tz = options.timeZone ?? 'UTC';
  }

  estimateCostUsd(modelId: string, usage: Usage): number | undefined {
    const p = this.#pricing.get(modelId);
    if (!p) return undefined;
    return roundUsd(
      (usage.inputTokens * p.inputPerMTok +
        usage.outputTokens * p.outputPerMTok +
        usage.cacheReadTokens * (p.cacheReadPerMTok ?? p.inputPerMTok) +
        usage.cacheWriteTokens * (p.cacheWritePerMTok ?? p.inputPerMTok)) /
        1_000_000,
    );
  }

  async check(input: { request: RoutingRequest; connection: ProviderConnection; modelId: string }): Promise<BudgetCheck> {
    const { request, connection, modelId } = input;
    if (connection.billing !== 'paid') return { allow: true };

    const limits = await this.#limits(request.userId);
    const estimate = request.estimatedTokens ? (this.estimateCostUsd(modelId, request.estimatedTokens) ?? 0) : 0;

    if (limits.confirmAboveUsd !== undefined && estimate > limits.confirmAboveUsd && !request.userConfirmedCost) {
      return { allow: false, reason: 'confirmation_required' };
    }

    const dayStart = startOfDay(this.#now(), this.#tz);
    const monthStart = startOfMonth(this.#now(), this.#tz);
    const userId = request.userId;

    const checks: { limit: number | undefined; filter: SpendFilter; reason: string }[] = [
      { limit: limits.maxDailyUsd, filter: { userId, since: dayStart }, reason: 'daily_budget_exhausted' },
      { limit: limits.maxMonthlyUsd, filter: { userId, since: monthStart }, reason: 'monthly_budget_exhausted' },
      { limit: limits.perProviderMonthlyUsd?.[connection.providerId], filter: { userId, since: monthStart, providerId: connection.providerId }, reason: 'provider_budget_exhausted' },
      { limit: limits.perWorkspaceMonthlyUsd?.[request.workspaceId], filter: { userId, since: monthStart, workspaceId: request.workspaceId }, reason: 'workspace_budget_exhausted' },
    ];
    if (request.projectId) checks.push({ limit: limits.perProjectUsd?.[request.projectId], filter: { userId, since: EPOCH, projectId: request.projectId }, reason: 'project_budget_exhausted' });
    if (request.workflowId) checks.push({ limit: limits.perWorkflowUsd?.[request.workflowId], filter: { userId, since: EPOCH, workflowId: request.workflowId }, reason: 'workflow_budget_exhausted' });
    if (request.agentId) checks.push({ limit: limits.perAgentMonthlyUsd?.[request.agentId], filter: { userId, since: monthStart, agentId: request.agentId }, reason: 'agent_budget_exhausted' });

    for (const c of checks) {
      if (c.limit === undefined) continue;
      const spent = await this.#ledger.sum(c.filter);
      if (spent + estimate >= c.limit) return { allow: false, reason: c.reason };
    }
    return { allow: true };
  }

  async recordUsage(input: { request: RoutingRequest; connection: ProviderConnection; modelId: string; usage: Usage }): Promise<void> {
    const { request, connection, modelId, usage } = input;
    if (connection.billing !== 'paid') return;
    const cost = this.estimateCostUsd(modelId, usage);
    const entry: SpendEntry = {
      requestId: request.requestId,
      userId: request.userId,
      workspaceId: request.workspaceId,
      providerId: connection.providerId,
      connectionId: connection.id,
      modelId,
      costUsd: cost ?? 0,
      priced: cost !== undefined,
      usage,
      at: new Date(this.#now()).toISOString(),
    };
    if (request.projectId) entry.projectId = request.projectId;
    if (request.workflowId) entry.workflowId = request.workflowId;
    if (request.agentId) entry.agentId = request.agentId;
    await this.#ledger.add(entry);
  }

  async status(userId: string): Promise<BudgetStatus> {
    const limits = await this.#limits(userId);
    const out: BudgetStatus = {};
    if (limits.maxDailyUsd !== undefined) out.daily = { spentUsd: await this.#ledger.sum({ userId, since: startOfDay(this.#now(), this.#tz) }), limitUsd: limits.maxDailyUsd };
    if (limits.maxMonthlyUsd !== undefined) out.monthly = { spentUsd: await this.#ledger.sum({ userId, since: startOfMonth(this.#now(), this.#tz) }), limitUsd: limits.maxMonthlyUsd };
    return out;
  }
}

/** Round to micro-dollars to avoid binary floating-point noise in ledgers. */
function roundUsd(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

// ---------- Time-zone aware windows (no dependencies) ----------

function localParts(ms: number, tz: string): { year: number; month: number; day: number } {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const [y, m, d] = f.format(new Date(ms)).split('-').map(Number) as [number, number, number];
  return { year: y, month: m, day: d };
}

/** UTC instant at which the given local calendar date starts in tz. */
function localMidnightUtc(year: number, month: number, day: number, tz: string): string {
  // Guess UTC midnight, then correct by the zone offset at that instant (handles DST well enough for budgets).
  const guess = Date.UTC(year, month - 1, day);
  const offsetMs = zoneOffsetMs(guess, tz);
  return new Date(guess - offsetMs).toISOString();
}

function zoneOffsetMs(ms: number, tz: string): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p['year']), Number(p['month']) - 1, Number(p['day']), Number(p['hour']), Number(p['minute']), Number(p['second']));
  return asUtc - ms;
}

function startOfDay(ms: number, tz: string): string {
  const { year, month, day } = localParts(ms, tz);
  return localMidnightUtc(year, month, day, tz);
}

function startOfMonth(ms: number, tz: string): string {
  const { year, month } = localParts(ms, tz);
  return localMidnightUtc(year, month, 1, tz);
}
