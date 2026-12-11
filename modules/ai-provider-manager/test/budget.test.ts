/**
 * P1-08 Paid Mode budgets (spec 5.7 spending controls).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BudgetManager, type BudgetLimits, type SpendLedger, type SpendEntry } from '../src/budget.ts';
import { claudeApi, req } from './fixtures.ts';

class MemoryLedger implements SpendLedger {
  entries: SpendEntry[] = [];
  async add(e: SpendEntry) { this.entries.push(e); }
  async sum(filter: { userId: string; since: string; workspaceId?: string; projectId?: string; workflowId?: string; agentId?: string; providerId?: string }) {
    return this.entries
      .filter((e) => e.userId === filter.userId && e.at >= filter.since)
      .filter((e) => !filter.workspaceId || e.workspaceId === filter.workspaceId)
      .filter((e) => !filter.projectId || e.projectId === filter.projectId)
      .filter((e) => !filter.workflowId || e.workflowId === filter.workflowId)
      .filter((e) => !filter.agentId || e.agentId === filter.agentId)
      .filter((e) => !filter.providerId || e.providerId === filter.providerId)
      .reduce((s, e) => s + e.costUsd, 0);
  }
}

const pricing = new Map([['text-model', { inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75 }]]);
const NOW = Date.parse('2026-11-16T10:00:00Z'); // a Monday mid-month

function manager(limits: BudgetLimits, ledger = new MemoryLedger(), now = NOW) {
  return { ledger, m: new BudgetManager({ ledger, pricing, limits: async () => limits, now: () => now, timeZone: 'Asia/Kolkata' }) };
}

describe('BudgetManager.estimate', () => {
  it('prices a request from input/output token estimates and model pricing', () => {
    const { m } = manager({});
    const usd = m.estimateCostUsd('text-model', { inputTokens: 100_000, outputTokens: 10_000, cacheWriteTokens: 0, cacheReadTokens: 0 });
    assert.equal(usd, 0.45);
  });

  it('prices cache reads and writes separately', () => {
    const { m } = manager({});
    const usd = m.estimateCostUsd('text-model', { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1_000_000, cacheReadTokens: 1_000_000 });
    assert.equal(usd, 3.75 + 0.3);
  });

  it('returns undefined for models with no pricing (cost unknown, not zero)', () => {
    const { m } = manager({});
    assert.equal(m.estimateCostUsd('mystery', { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 }), undefined);
  });
});

describe('BudgetManager.check (BudgetGate)', () => {
  it('allows when no limits are configured', async () => {
    const { m } = manager({});
    const c = await m.check({ request: req(), connection: claudeApi, modelId: 'text-model' });
    assert.deepEqual(c, { allow: true });
  });

  it('pauses when the daily limit is exhausted, naming the limit', async () => {
    const { m, ledger } = manager({ maxDailyUsd: 1 });
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 1.0, at: '2026-11-16T04:00:00Z' });
    const c = await m.check({ request: req(), connection: claudeApi, modelId: 'text-model' });
    assert.equal(c.allow, false);
    assert.equal(c.reason, 'daily_budget_exhausted');
  });

  it('daily window follows the user time zone (spend before local midnight does not count)', async () => {
    // 2026-11-15T20:00Z is 01:30 IST on the 16th → counts. 2026-11-15T18:00Z is 23:30 IST on the 15th → does not.
    const { m, ledger } = manager({ maxDailyUsd: 1 });
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 0.9, at: '2026-11-15T18:00:00Z' });
    const c1 = await m.check({ request: req(), connection: claudeApi, modelId: 'text-model' });
    assert.equal(c1.allow, true);
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 0.9, at: '2026-11-15T20:00:00Z' });
    const c2 = await m.check({ request: req(), connection: claudeApi, modelId: 'text-model' });
    assert.equal(c2.allow, true, 'under limit until the estimate is added');
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 0.2, at: '2026-11-16T09:00:00Z' });
    const c3 = await m.check({ request: req(), connection: claudeApi, modelId: 'text-model' });
    assert.equal(c3.allow, false);
  });

  it('enforces monthly, per-provider, per-workspace, per-project, per-workflow and per-agent limits', async () => {
    const base = { userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', at: '2026-11-10T00:00:00Z' };
    const cases: [BudgetLimits, Partial<SpendEntry>, string][] = [
      [{ maxMonthlyUsd: 5 }, { costUsd: 5 }, 'monthly_budget_exhausted'],
      [{ perProviderMonthlyUsd: { anthropic: 2 } }, { costUsd: 2 }, 'provider_budget_exhausted'],
      [{ perWorkspaceMonthlyUsd: { 'ws-personal': 2 } }, { costUsd: 2 }, 'workspace_budget_exhausted'],
      [{ perProjectUsd: { 'proj-1': 1 } }, { costUsd: 1, projectId: 'proj-1' }, 'project_budget_exhausted'],
      [{ perWorkflowUsd: { 'wf-1': 1 } }, { costUsd: 1, workflowId: 'wf-1' }, 'workflow_budget_exhausted'],
      [{ perAgentMonthlyUsd: { 'agent-dev': 1 } }, { costUsd: 1, agentId: 'agent-dev' }, 'agent_budget_exhausted'],
    ];
    for (const [limits, entry, reason] of cases) {
      const { m, ledger } = manager(limits);
      await ledger.add({ ...base, ...entry } as SpendEntry);
      const c = await m.check({ request: req({ projectId: 'proj-1', workflowId: 'wf-1', agentId: 'agent-dev' }), connection: claudeApi, modelId: 'text-model' });
      assert.equal(c.allow, false, reason);
      assert.equal(c.reason, reason);
    }
  });

  it('counts the estimated cost of this request toward the limit', async () => {
    const { m, ledger } = manager({ maxDailyUsd: 1 });
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 0.95, at: '2026-11-16T09:00:00Z' });
    const c = await m.check({ request: req({ estimatedTokens: { inputTokens: 50_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 } }), connection: claudeApi, modelId: 'text-model' });
    assert.equal(c.allow, false, '0.95 + 0.15 estimate > 1');
  });

  it('requires confirmation above a per-request threshold instead of silently running', async () => {
    const { m } = manager({ confirmAboveUsd: 0.1 });
    const c = await m.check({ request: req({ estimatedTokens: { inputTokens: 100_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 } }), connection: claudeApi, modelId: 'text-model' });
    assert.equal(c.allow, false);
    assert.equal(c.reason, 'confirmation_required');
  });

  it('allows a confirmed request above the threshold', async () => {
    const { m } = manager({ confirmAboveUsd: 0.1 });
    const c = await m.check({ request: req({ estimatedTokens: { inputTokens: 100_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 }, userConfirmedCost: true }), connection: claudeApi, modelId: 'text-model' });
    assert.equal(c.allow, true);
  });

  it('never blocks free or local connections', async () => {
    const { m, ledger } = manager({ maxDailyUsd: 0 });
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 100, at: '2026-11-16T09:00:00Z' });
    const c = await m.check({ request: req(), connection: { ...claudeApi, billing: 'free' }, modelId: 'text-model' });
    assert.equal(c.allow, true);
  });
});

describe('BudgetManager.recordUsage', () => {
  it('writes a priced ledger entry from actual usage', async () => {
    const { m, ledger } = manager({});
    await m.recordUsage({ request: req({ projectId: 'p' }), connection: claudeApi, modelId: 'text-model', usage: { inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 } });
    assert.equal(ledger.entries.length, 1);
    assert.equal(ledger.entries[0]!.costUsd, 3);
    assert.equal(ledger.entries[0]!.projectId, 'p');
    assert.equal(ledger.entries[0]!.at, new Date(NOW).toISOString());
  });

  it('records unknown-price usage with costUsd 0 and priced=false so it is visible, not hidden', async () => {
    const { m, ledger } = manager({});
    await m.recordUsage({ request: req(), connection: claudeApi, modelId: 'mystery', usage: { inputTokens: 10, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } });
    assert.equal(ledger.entries[0]!.costUsd, 0);
    assert.equal(ledger.entries[0]!.priced, false);
  });

  it('skips the ledger for free and local connections', async () => {
    const { m, ledger } = manager({});
    await m.recordUsage({ request: req(), connection: { ...claudeApi, billing: 'free' }, modelId: 'text-model', usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } });
    assert.equal(ledger.entries.length, 0);
  });
});

describe('BudgetManager.status', () => {
  it('reports spend vs. limit for each configured window', async () => {
    const { m, ledger } = manager({ maxDailyUsd: 2, maxMonthlyUsd: 10 });
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 0.5, at: '2026-11-16T09:00:00Z' });
    await ledger.add({ userId: 'owner', workspaceId: 'ws-personal', providerId: 'anthropic', connectionId: 'claude-api', modelId: 'text-model', costUsd: 3, at: '2026-11-02T09:00:00Z' });
    const s = await m.status('owner');
    assert.deepEqual(s.daily, { spentUsd: 0.5, limitUsd: 2 });
    assert.deepEqual(s.monthly, { spentUsd: 3.5, limitUsd: 10 });
  });
});
