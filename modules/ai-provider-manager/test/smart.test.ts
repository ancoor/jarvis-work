/**
 * Smart mode (ADR-0009): the owner picks "Smart" and JARVIS picks the tier
 * per request. Offline -> local; simple talk -> free, then local; complex ->
 * paid, then free, then local. Tiers the owner hasn't configured drop out, so
 * with only a local model everything stays local.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assessComplexity, smartPlan } from '../src/policy/smart.ts';

const ask = (text: string, extra: Partial<Parameters<typeof assessComplexity>[0]> = {}) =>
  assessComplexity({ text, requiredCapabilities: ['text', 'streaming'], ...extra });

describe('assessComplexity', () => {
  it('everyday talk is simple', () => {
    for (const t of ['What are you doing?', 'hi', 'Thanks!', "What's 2 plus 2?", 'Remind me to buy milk', 'Tell me a joke']) {
      assert.equal(ask(t).level, 'simple', t);
    }
  });

  it('analysis, design, debugging, planning and writing code are complex', () => {
    for (const t of [
      'Design a database schema for a library system with loans and holds',
      'Can you debug this stack trace for me?',
      'Compare Postgres and MongoDB for my use case and explain the trade-offs',
      'Write a Python function that parses ISO dates',
      'Explain step by step how RSA key generation works',
      'Make a 3-month plan for the product launch',
    ]) {
      const r = ask(t);
      assert.equal(r.level, 'complex', t);
      assert.ok(r.reasons.length > 0, `${t} says why`);
    }
  });

  it('code blocks and long messages are complex', () => {
    assert.equal(ask('why does this fail?\n```js\nconst x = await y;\n```').level, 'complex');
    assert.equal(ask('word '.repeat(200)).level, 'complex');
  });

  it('a request needing reasoning or tools is complex', () => {
    assert.equal(ask('hello', { requiredCapabilities: ['text', 'reasoning'] }).level, 'complex');
    assert.equal(ask('hello', { requiredCapabilities: ['text', 'tool_calling'] }).level, 'complex');
  });
});

describe('smartPlan', () => {
  const all = { local: true, free: true, paid: true };

  it('offline always means local', () => {
    assert.deepEqual(smartPlan({ level: 'complex', online: false, available: all }), ['local']);
    assert.deepEqual(smartPlan({ level: 'simple', online: false, available: all }), ['local']);
  });

  it('simple talk uses free models, then local, and never pays', () => {
    assert.deepEqual(smartPlan({ level: 'simple', online: true, available: all }), ['free', 'local']);
  });

  it('complex work goes premium first, then free, then local', () => {
    assert.deepEqual(smartPlan({ level: 'complex', online: true, available: all }), ['paid', 'free', 'local']);
  });

  it('tiers that are not configured drop out', () => {
    assert.deepEqual(smartPlan({ level: 'complex', online: true, available: { local: true, free: true, paid: false } }), ['free', 'local']);
    assert.deepEqual(smartPlan({ level: 'simple', online: true, available: { local: false, free: true, paid: true } }), ['free']);
  });

  it('with only a local model, everything stays local', () => {
    const onlyLocal = { local: true, free: false, paid: false };
    assert.deepEqual(smartPlan({ level: 'complex', online: true, available: onlyLocal }), ['local']);
    assert.deepEqual(smartPlan({ level: 'simple', online: true, available: onlyLocal }), ['local']);
  });

  it('simple talk with only paid configured still answers (paid) rather than refusing', () => {
    assert.deepEqual(smartPlan({ level: 'simple', online: true, available: { local: false, free: false, paid: true } }), ['paid']);
  });
});
