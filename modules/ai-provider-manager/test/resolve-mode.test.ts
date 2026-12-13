import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEffectiveMode } from '../src/index.ts';

describe('resolveEffectiveMode (spec 5.9)', () => {
  it('uses precedence task > project > workspace > global', () => {
    const r = resolveEffectiveMode({ global: { mode: 'free' }, workspace: { mode: 'paid' }, task: { mode: 'local' } });
    assert.deepEqual(r, { ok: true, effective: { mode: 'local', localOnly: false, decidedBy: 'task' } });
  });

  it('falls back to the global default', () => {
    const r = resolveEffectiveMode({ global: { mode: 'paid' } });
    assert.ok(r.ok && r.effective.mode === 'paid' && r.effective.decidedBy === 'global');
  });

  it('refuses to weaken a local-only workspace with a task-level cloud mode', () => {
    const r = resolveEffectiveMode({ global: { mode: 'free' }, workspace: { mode: 'local', localOnly: true }, task: { mode: 'paid' } });
    assert.equal(r.ok, false);
  });

  it('allows the override only with explicit user authorization', () => {
    const r = resolveEffectiveMode(
      { global: { mode: 'free' }, workspace: { mode: 'local', localOnly: true }, task: { mode: 'paid' } },
      { userAuthorizedPrivacyOverride: true },
    );
    assert.ok(r.ok && r.effective.mode === 'paid');
  });
});
