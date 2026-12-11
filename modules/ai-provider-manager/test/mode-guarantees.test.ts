/**
 * Critical tests from spec Part 14.1:
 * - Free Mode never invokes Paid connections.
 * - Local Mode never invokes cloud providers.
 * - Same-provider account fallback is never attempted when prohibited.
 * - Workspace assignment selects the correct account of a multi-account provider.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findEligibleConnections, decideFallback } from '../src/index.ts';
import { ALL, catalog, claudeApi, defaultSettings, gemini1, gemini2, ollama, req } from './fixtures.ts';

const ids = (r: { candidates: { connection: { id: string } }[] }) => r.candidates.map((c) => c.connection.id);

describe('Free Mode', () => {
  it('never includes paid or local connections by default', () => {
    const r = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req(), connections: ALL });
    for (const c of r.candidates) {
      assert.equal(c.connection.billing, 'free', `${c.connection.id} is not free`);
      assert.notEqual(c.connection.connectionType, 'local_endpoint');
    }
    assert.ok(!ids(r).includes('claude-api'));
    assert.ok(!ids(r).includes('ollama'));
  });

  it('uses the account assigned to the workspace, and excludes accounts assigned elsewhere', () => {
    const r = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req({ workspaceId: 'ws-personal' }), connections: ALL });
    assert.equal(r.candidates[0]?.connection.id, 'gemini-1');
    assert.ok(!ids(r).includes('gemini-2'));
    assert.deepEqual(r.excluded.find((e) => e.connectionId === 'gemini-2'), { connectionId: 'gemini-2', reason: 'assigned_elsewhere' });

    const r2 = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req({ workspaceId: 'ws-research' }), connections: ALL });
    assert.equal(r2.candidates[0]?.connection.id, 'gemini-2');
  });

  it('adds local models only as a last-resort fallback when the user enabled it', () => {
    const r = findEligibleConnections({
      mode: 'free',
      settings: { ...defaultSettings, localFallbackInFreeMode: true },
      request: req(),
      connections: ALL,
    });
    const last = r.candidates.at(-1);
    assert.equal(last?.connection.id, 'ollama');
    assert.equal(last?.tier, 'local_fallback');
    assert.ok(!ids(r).includes('claude-api'));
  });

  it('on quota exhaustion, falls back to a different provider and never to another Gemini account', () => {
    const r = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req(), connections: ALL });
    const failed = r.candidates[0]!;
    assert.equal(failed.connection.id, 'gemini-1');

    const d = decideFallback({
      mode: 'free', settings: defaultSettings, localOnly: false, request: req(),
      failed, error: 'quota_exhausted', remaining: r.candidates, attempted: new Set(['gemini-1']), catalog,
    });
    assert.equal(d.kind, 'try');
    if (d.kind !== 'try') return;
    assert.equal(d.candidate.connection.providerId, 'other-free');
    assert.ok(d.skipped.some((s) => s.connectionId === 'gemini-3' && s.reason === 'same_provider_account_fallback_prohibited'));
  });

  it('pauses (never starts paid usage) when no eligible connection remains', () => {
    const r = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req(), connections: [gemini1, gemini2] });
    const d = decideFallback({
      mode: 'free', settings: defaultSettings, localOnly: false, request: req(),
      failed: r.candidates[0]!, error: 'rate_limited', remaining: r.candidates, attempted: new Set(['gemini-1']), catalog,
    });
    assert.equal(d.kind, 'pause');
    if (d.kind !== 'pause') return;
    assert.deepEqual(d.options, ['wait', 'switch_task_to_local', 'switch_task_to_paid']);
  });
});

describe('Paid Mode', () => {
  it('only includes paid cloud connections, with Claude eligible', () => {
    const r = findEligibleConnections({ mode: 'paid', settings: defaultSettings, request: req(), connections: ALL });
    assert.ok(ids(r).includes('claude-api'));
    for (const c of r.candidates) assert.equal(c.connection.billing, 'paid');
    assert.ok(!ids(r).includes('ollama'));
    assert.ok(!ids(r).includes('gemini-1'));
  });

  it('never uses a developer tool connection (Claude Code) for general inference', () => {
    const r = findEligibleConnections({ mode: 'paid', settings: defaultSettings, request: req(), connections: ALL });
    assert.ok(!ids(r).includes('claude-code'));
    assert.ok(r.excluded.some((e) => e.connectionId === 'claude-code' && e.reason === 'developer_tool_not_inference'));
  });

  it('filters by capability (vision request only matches Claude)', () => {
    const r = findEligibleConnections({ mode: 'paid', settings: defaultSettings, request: req({ requiredCapabilities: ['text', 'vision'] }), connections: ALL });
    assert.deepEqual(ids(r), ['claude-api']);
  });
});

describe('Local Mode', () => {
  it('never includes cloud connections, including third-party-hosted OpenAI-compatible endpoints', () => {
    const r = findEligibleConnections({ mode: 'local', settings: defaultSettings, request: req(), connections: ALL });
    assert.deepEqual(ids(r), ['ollama']);
    assert.ok(r.excluded.some((e) => e.connectionId === 'hosted-compat' && e.reason === 'mode_mismatch'));
  });

  it('pauses without any cloud option when the local model fails and escalation is off', () => {
    const r = findEligibleConnections({ mode: 'local', settings: defaultSettings, request: req(), connections: [ollama, claudeApi] });
    const d = decideFallback({
      mode: 'local', settings: defaultSettings, localOnly: false, request: req(),
      failed: r.candidates[0]!, error: 'network_failure', remaining: r.candidates, attempted: new Set(['ollama']), catalog,
    });
    assert.equal(d.kind, 'pause');
    if (d.kind !== 'pause') return;
    assert.deepEqual(d.options, ['wait']);
  });

  it('offers per-request escalation only when enabled and the workspace is not local-only', () => {
    const base = findEligibleConnections({ mode: 'local', settings: defaultSettings, request: req(), connections: [ollama] });
    const settings = { ...defaultSettings, localEscalation: 'ask_per_request' as const };
    const common = { mode: 'local' as const, settings, request: req(), failed: base.candidates[0]!, error: 'model_unavailable' as const, remaining: base.candidates, attempted: new Set(['ollama']), catalog };

    const open = decideFallback({ ...common, localOnly: false });
    assert.ok(open.kind === 'pause' && open.options.includes('escalate_this_request'));

    const strict = decideFallback({ ...common, localOnly: true });
    assert.ok(strict.kind === 'pause' && !strict.options.includes('escalate_this_request'));
  });
});

describe('Fallback safety', () => {
  it('does not fall back on non-recoverable errors', () => {
    const r = findEligibleConnections({ mode: 'paid', settings: defaultSettings, request: req(), connections: ALL });
    const d = decideFallback({
      mode: 'paid', settings: defaultSettings, localOnly: false, request: req(),
      failed: r.candidates[0]!, error: 'policy_violation', remaining: r.candidates, attempted: new Set(), catalog,
    });
    assert.deepEqual(d, { kind: 'fail', reason: 'non_recoverable_error', error: 'policy_violation' });
  });

  it('does not auto-retry non-idempotent actions without an idempotency key', () => {
    const request = req({ nonIdempotent: true });
    const r = findEligibleConnections({ mode: 'paid', settings: defaultSettings, request, connections: ALL });
    const d = decideFallback({
      mode: 'paid', settings: defaultSettings, localOnly: false, request,
      failed: r.candidates[0]!, error: 'network_failure', remaining: r.candidates, attempted: new Set(), catalog,
    });
    assert.equal(d.kind, 'fail');
  });

  it('treats providers missing from the catalog as same-provider fallback prohibited', () => {
    const r = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req(), connections: ALL });
    const d = decideFallback({
      mode: 'free', settings: defaultSettings, localOnly: false, request: req(),
      failed: r.candidates[0]!, error: 'quota_exhausted', remaining: r.candidates, attempted: new Set(['gemini-1']), catalog: new Map(),
    });
    assert.ok(d.kind === 'try' && d.candidate.connection.providerId !== 'google-gemini');
  });
});
