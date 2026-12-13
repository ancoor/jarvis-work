/**
 * P2-02 Memory importance scoring and decay (spec Module 05, 7.7).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { importanceScore, effectiveImportance, type MemoryScoringInput } from '../src/importance.ts';

const base: MemoryScoringInput = {
  category: 'personal_fact',
  provenance: 'confirmed',
  recurrence: 1,
  isCorrection: false,
  linkedToMistake: false,
  difficulty: 0,
  pinned: false,
};

describe('importanceScore', () => {
  it('returns a value in [0,1]', () => {
    assert.ok(importanceScore(base) >= 0 && importanceScore(base) <= 1);
  });

  it('a pinned memory is always maximally important', () => {
    assert.equal(importanceScore({ ...base, pinned: true }), 1);
    assert.equal(importanceScore({ ...base, pinned: true, provenance: 'inferred', recurrence: 0 }), 1);
  });

  it('confirmed memories outrank otherwise-identical inferred ones', () => {
    assert.ok(importanceScore({ ...base, provenance: 'confirmed' }) > importanceScore({ ...base, provenance: 'inferred' }));
  });

  it('recurrence raises importance but with diminishing returns', () => {
    const one = importanceScore({ ...base, recurrence: 1 });
    const five = importanceScore({ ...base, recurrence: 5 });
    const fifty = importanceScore({ ...base, recurrence: 50 });
    assert.ok(five > one);
    assert.ok(fifty > five);
    assert.ok(five - one > fifty - five, 'diminishing returns');
  });

  it('a correction to a repeated mistake scores higher than a minor detail (spec 7.7)', () => {
    const correction = importanceScore({ ...base, category: 'correction', isCorrection: true, linkedToMistake: true, recurrence: 3 });
    const minor = importanceScore({ ...base, category: 'personal_fact', recurrence: 1 });
    assert.ok(correction > minor);
  });

  it('weights categories: decisions and corrections above conversation chatter', () => {
    assert.ok(importanceScore({ ...base, category: 'decision' }) > importanceScore({ ...base, category: 'conversation' }));
  });

  it('is monotonic in difficulty', () => {
    assert.ok(importanceScore({ ...base, difficulty: 1 }) >= importanceScore({ ...base, difficulty: 0 }));
  });
});

describe('effectiveImportance (decay)', () => {
  const now = Date.parse('2026-11-16T00:00:00Z');

  it('does not decay a freshly created memory', () => {
    const s = 0.8;
    assert.ok(Math.abs(effectiveImportance(s, { createdAtMs: now, lastAccessedMs: now, now }) - s) < 1e-6);
  });

  it('decays with age since last access, but never below a floor', () => {
    const s = 0.8;
    const month = 30 * 24 * 3600 * 1000;
    const aged = effectiveImportance(s, { createdAtMs: now - 12 * month, lastAccessedMs: now - 12 * month, now });
    assert.ok(aged < s);
    assert.ok(aged > 0);
  });

  it('recent access refreshes importance (recency beats age)', () => {
    const s = 0.8;
    const month = 30 * 24 * 3600 * 1000;
    const old = effectiveImportance(s, { createdAtMs: now - 12 * month, lastAccessedMs: now - 12 * month, now });
    const refreshed = effectiveImportance(s, { createdAtMs: now - 12 * month, lastAccessedMs: now - 1 * month, now });
    assert.ok(refreshed > old);
  });

  it('pinned/confirmed memories can opt out of decay', () => {
    const s = 0.5;
    const year = 365 * 24 * 3600 * 1000;
    assert.equal(effectiveImportance(s, { createdAtMs: now - year, lastAccessedMs: now - year, now, noDecay: true }), s);
  });
});
