import { it } from 'node:test';
import assert from 'node:assert/strict';
import { usageSummary } from '../src/repositories/request-logs.ts';
import type { Queryable } from '../src/queryable.ts';

it('usageSummary maps counts and sums to numbers and scopes both queries to the user and period', async () => {
  const seen: { text: string; params: readonly unknown[] | undefined }[] = [];
  const q: Queryable = {
    async query(text, params) {
      seen.push({ text, params });
      if (text.includes('GROUP BY provider_id')) {
        return { rows: [{ provider_id: 'anthropic', model_id: 'm1', requests: '12', errors: '2', input_tokens: '1000', output_tokens: '400', cost: '0.52', unpriced: '1', latency: '1234.6' }], rowCount: 1 } as never;
      }
      return { rows: [{ day: '2026-11-21', cost: '0.52', requests: '12' }], rowCount: 1 } as never;
    },
  };
  const since = new Date('2026-11-01T00:00:00Z');
  const s = await usageSummary(q, 'u-1', since);
  assert.deepEqual(s.rows[0], { providerId: 'anthropic', modelId: 'm1', requests: 12, errors: 2, inputTokens: 1000, outputTokens: 400, costUsd: 0.52, unpriced: 1, avgLatencyMs: 1235 });
  assert.deepEqual(s.perDay, [{ day: '2026-11-21', costUsd: 0.52, requests: 12 }]);
  assert.equal(seen.length, 2);
  assert.ok(seen.every((c) => c.params?.[0] === 'u-1' && c.params?.[1] === since));
});
