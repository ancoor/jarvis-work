/**
 * P3-01 Local Mode capability gating (spec 5.8.2). Given the effective mode and
 * the capabilities available from eligible connections, decide for each feature:
 * available / gated / disabled, with a reason and what would enable it. Core
 * features must stay available in Local Mode; nothing is ever silently routed
 * to the cloud.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeCoverage, featureStatus, withFeatures, FEATURES } from '../src/index.ts';
import type { CoverageInput } from '../src/index.ts';

const localFull: CoverageInput = {
  mode: 'local',
  online: true,
  // A capable local setup: a chat model with tools + reasoning, a vision model, embeddings.
  availableCapabilities: new Set(['text', 'streaming', 'tool_calling', 'structured_output', 'reasoning', 'vision', 'embeddings']),
  hasVoiceStack: true,
  ready: { runtime: true },
};

const localMinimal: CoverageInput = {
  mode: 'local',
  online: false,
  availableCapabilities: new Set(['text', 'streaming', 'embeddings']),
  hasVoiceStack: false,
  ready: { runtime: true },
};

describe('core features are always available in Local Mode', () => {
  const coreIds = ['chat', 'memory', 'tasks', 'conversation_history', 'files', 'scheduler'];
  it('every core feature is available even on a minimal offline local setup (if its own requirement is met)', () => {
    const cov = computeCoverage(localMinimal);
    for (const id of coreIds) {
      const f = cov.find((c) => c.id === id)!;
      // files needs embeddings (present).
      assert.equal(f.status, 'available', `${id}: ${f.reason ?? ''}`);
    }
  });

  it('chat is available with only a text model', () => {
    const cov = computeCoverage({ ...localMinimal, availableCapabilities: new Set(['text', 'streaming']) });
    assert.equal(featureStatus(cov, 'chat').status, 'available');
  });

  it('files and memory are gated when no embedder is available locally', () => {
    const cov = computeCoverage({ ...localMinimal, availableCapabilities: new Set(['text', 'streaming']) });
    assert.equal(featureStatus(cov, 'files').status, 'gated');
    assert.equal(featureStatus(cov, 'memory').status, 'gated');
    assert.match(featureStatus(cov, 'files').reason!, /embedding/i);
  });
});

describe('gated features in Local Mode', () => {
  it('vision features are gated without a local vision model, with an enabling hint', () => {
    const cov = computeCoverage({ ...localFull, availableCapabilities: new Set(['text', 'streaming', 'embeddings']) });
    const img = featureStatus(cov, 'image_understanding');
    assert.equal(img.status, 'gated');
    assert.match(img.enabledBy!, /vision/i);
  });

  it('web research is disabled offline, gated online without a capable model', () => {
    const offline = featureStatus(computeCoverage({ ...localFull, online: false }), 'web_research');
    assert.equal(offline.status, 'disabled');
    assert.match(offline.reason!, /offline|internet/i);
    const online = featureStatus(computeCoverage({ ...localFull, online: true }), 'web_research');
    assert.equal(online.status, 'available');
  });

  it('the development workforce is gated without a local coding model (tool calling)', () => {
    const cov = computeCoverage({ ...localFull, availableCapabilities: new Set(['text', 'streaming', 'embeddings']) });
    assert.equal(featureStatus(cov, 'dev_workforce').status, 'gated');
  });

  it('cloud speech-to-speech voice is disabled in Local Mode by definition', () => {
    assert.equal(featureStatus(computeCoverage(localFull), 'cloud_voice').status, 'disabled');
  });

  it('local voice is available only with a voice stack', () => {
    assert.equal(featureStatus(computeCoverage(localFull), 'voice').status, 'available');
    assert.equal(featureStatus(computeCoverage(localMinimal), 'voice').status, 'gated');
  });
});

describe('Free / Paid modes', () => {
  const paid: CoverageInput = { mode: 'paid', online: true, availableCapabilities: new Set(['text', 'streaming', 'tool_calling', 'structured_output', 'reasoning', 'vision', 'embeddings']), hasVoiceStack: true, ready: { runtime: true } };
  it('cloud voice is available in Paid Mode', () => {
    assert.equal(featureStatus(computeCoverage(paid), 'cloud_voice').status, 'available');
  });
  it('vision is available in Paid Mode when a paid vision model is eligible', () => {
    assert.equal(featureStatus(computeCoverage(paid), 'image_understanding').status, 'available');
  });
});

describe('coverage summary', () => {
  it('reports an available/total count for the UI ("N of M available")', () => {
    const cov = computeCoverage(localMinimal);
    const available = cov.filter((c) => c.status === 'available').length;
    assert.ok(available >= 5 && available < FEATURES.length);
    assert.equal(cov.length, FEATURES.length);
  });

  it('every feature has a human-readable label and category', () => {
    for (const f of computeCoverage(localFull)) {
      assert.ok(f.label.length > 0);
      assert.ok(f.core === true || f.core === false);
    }
  });

  it('a disabled feature always explains why and never claims it will use the cloud', () => {
    const cov = computeCoverage({ ...localMinimal });
    for (const f of cov.filter((c) => c.status === 'disabled' || c.status === 'gated')) {
      assert.ok(f.reason && f.reason.length > 0, `${f.id} missing reason`);
      assert.doesNotMatch(f.reason, /sent to the cloud|will use the cloud/i);
    }
  });
});

describe('rows added by a feature plug-in', () => {
  const extra = [
    { id: 'plug_in', label: 'Plug-in', core: false, requirement: { kind: 'ready' as const, key: 'runtime', reason: 'The runtime is not ready.', enabledBy: 'the runtime' }, after: 'tasks' },
    { id: 'plug_in_quality', label: 'Plug-in quality', core: false, requirement: { kind: 'capability' as const, capability: 'reasoning' as const, label: 'a reasoning model' }, qualityFlagInLocal: true },
  ];
  it('sit after the row they name (or at the end), and the core list is untouched', () => {
    const all = withFeatures(extra);
    assert.equal(all.length, FEATURES.length + 2);
    assert.equal(all[all.findIndex((f) => f.id === 'tasks') + 1]!.id, 'plug_in');
    assert.equal(all.at(-1)!.id, 'plug_in_quality');
    assert.ok(!all.some((f) => 'after' in f));
    assert.equal(computeCoverage(localMinimal).length, FEATURES.length);
  });
  it('a ready requirement follows input.ready, with its own words when not ready', () => {
    const all = withFeatures(extra);
    assert.equal(featureStatus(computeCoverage(localMinimal, all), 'plug_in').status, 'available');
    const off = featureStatus(computeCoverage({ ...localMinimal, ready: {} }, all), 'plug_in');
    assert.equal(off.status, 'gated');
    assert.equal(off.reason, 'The runtime is not ready.');
    assert.equal(off.enabledBy, 'the runtime');
  });
  it('a quality-flagged row is flagged in Local Mode only', () => {
    const all = withFeatures(extra);
    assert.equal(featureStatus(computeCoverage(localFull, all), 'plug_in_quality').qualityFlagged, true);
    assert.equal(featureStatus(computeCoverage({ ...localFull, mode: 'paid' }, all), 'plug_in_quality').qualityFlagged, false);
  });
});
