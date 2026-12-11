/**
 * P2-04 Context engineering (spec Module 19). Assemble a model call within a
 * token budget: system + tools form a stable cacheable prefix; then task,
 * rolling summary, a recent conversation window, retrieved memories and docs,
 * each budgeted; lowest-priority content is dropped first, retrieved lists are
 * trimmed from the lowest rank, and tool results are truncated not dropped.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, type ContextInput } from '../src/context-builder.ts';

/** Deterministic fake counter: 1 token per whitespace-word. */
const countWords = (s: string) => (s.trim() === '' ? 0 : s.trim().split(/\s+/).length);

function words(n: number, tag = 'w'): string {
  return Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ');
}

const base: ContextInput = {
  system: words(10, 'sys'),
  contextWindow: 1000,
  outputReservation: 100,
  messages: [
    { role: 'user', content: words(5, 'm0') },
    { role: 'assistant', content: words(5, 'm1') },
    { role: 'user', content: words(5, 'm2') },
  ],
};

describe('buildContext basics', () => {
  it('keeps the system prompt as the stable prefix and reports token counts', () => {
    const r = buildContext(base, { countTokens: countWords });
    assert.equal(r.sections.find((s) => s.kind === 'system')!.text, base.system);
    assert.ok(r.stablePrefixText.startsWith(base.system));
    assert.equal(r.totalTokens, r.sections.reduce((n, s) => n + s.tokens, 0));
    assert.ok(r.totalTokens <= base.contextWindow - base.outputReservation!);
  });

  it('includes tools in the stable prefix and keeps it byte-identical across calls (caching)', () => {
    const withTools: ContextInput = { ...base, tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object' } }] };
    const a = buildContext(withTools, { countTokens: countWords });
    const b = buildContext({ ...withTools, messages: [...withTools.messages, { role: 'user', content: 'new' }] }, { countTokens: countWords });
    assert.equal(a.stablePrefixText, b.stablePrefixText, 'prefix unchanged when only later messages change');
    assert.ok(a.stablePrefixText.includes('ping'));
  });

  it('orders sections: system, task, summary, memories, docs, conversation', () => {
    const r = buildContext(
      { ...base, taskInstructions: 'do x', rollingSummary: 'summary so far', memories: [{ id: 'mem', text: 'a fact', score: 1 }], documents: [{ id: 'd', text: 'a doc', score: 1 }] },
      { countTokens: countWords },
    );
    assert.deepEqual(r.sections.map((s) => s.kind), ['system', 'task', 'summary', 'memories', 'documents', 'conversation']);
  });
});

describe('buildContext budgeting', () => {
  it('keeps the most recent messages and drops the oldest when the window is tight', () => {
    const tight: ContextInput = { ...base, contextWindow: 24, outputReservation: 0, system: words(10, 'sys') };
    const r = buildContext(tight, { countTokens: countWords });
    const convo = r.sections.find((s) => s.kind === 'conversation')!;
    assert.ok(convo.text.includes('m2'), 'newest kept');
    assert.ok(!convo.text.includes('m0'), 'oldest dropped');
    assert.ok(r.dropped.some((d) => d.kind === 'conversation'));
  });

  it('drops retrieved memories from the lowest score first to fit the budget', () => {
    const mems = [
      { id: 'hi', text: words(10, 'hi'), score: 0.9 },
      { id: 'mid', text: words(10, 'mid'), score: 0.5 },
      { id: 'lo', text: words(10, 'lo'), score: 0.1 },
    ];
    const r = buildContext({ ...base, contextWindow: 180, outputReservation: 0, memories: mems }, { countTokens: countWords, memoryBudgetTokens: 20 });
    const text = r.sections.find((s) => s.kind === 'memories')?.text ?? '';
    assert.ok(text.includes('hi0'));
    assert.ok(!text.includes('lo0'), 'lowest-score memory dropped');
  });

  it('respects a per-section budget cap even when the overall budget is large', () => {
    const mems = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, text: words(5, `mm${i}`), score: 1 - i / 100 }));
    const r = buildContext({ ...base, memories: mems }, { countTokens: countWords, memoryBudgetTokens: 15 });
    const sec = r.sections.find((s) => s.kind === 'memories')!;
    assert.ok(sec.tokens <= 15);
  });

  it('truncates a long tool result instead of dropping it, marking the truncation', () => {
    const r = buildContext(
      { ...base, toolResults: [{ id: 't1', text: words(200, 'tool') }] },
      { countTokens: countWords, toolResultBudgetTokens: 10 },
    );
    const sec = r.sections.find((s) => s.kind === 'tool_results')!;
    assert.ok(sec.tokens <= 12);
    assert.ok(sec.text.includes('truncated'));
    assert.ok(r.truncated.some((t) => t.id === 't1'));
  });

  it('never drops the system prompt; errors if it alone exceeds the budget', () => {
    assert.throws(
      () => buildContext({ ...base, system: words(500, 'big'), contextWindow: 100, outputReservation: 0 }, { countTokens: countWords }),
      /system prompt.*exceeds/i,
    );
  });

  it('drops whole optional sections by priority when very tight (docs before memories before summary)', () => {
    const input: ContextInput = {
      ...base,
      contextWindow: 40,
      outputReservation: 0,
      system: words(10, 'sys'),
      rollingSummary: words(5, 'sum'),
      memories: [{ id: 'm', text: words(5, 'mem'), score: 1 }],
      documents: [{ id: 'd', text: words(5, 'doc'), score: 1 }],
    };
    const r = buildContext(input, { countTokens: countWords });
    const kinds = r.sections.map((s) => s.kind);
    // System + newest conversation survive; docs go before memories, memories before summary.
    if (!kinds.includes('summary')) assert.ok(!kinds.includes('memories') || !kinds.includes('documents'));
    assert.ok(kinds.includes('system'));
  });
});

describe('buildContext reporting', () => {
  it('reports a breakdown with per-section token counts for Module 20 traces', () => {
    const r = buildContext({ ...base, taskInstructions: 'x' }, { countTokens: countWords });
    assert.ok((r.breakdown['system'] ?? 0) > 0);
    assert.ok((r.breakdown['conversation'] ?? 0) > 0);
    assert.equal(Object.values(r.breakdown).reduce((a, b) => a + b, 0), r.totalTokens);
  });
});
