import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canSend, initialPhase, phaseReducer, type ChatPhase, type PhaseAction } from '../src/chat/phase.ts';

const run = (...a: PhaseAction[]): ChatPhase => a.reduce(phaseReducer, initialPhase);

describe('first load', () => {
  it('starts loading, never empty', () => assert.deepEqual(initialPhase, { phase: 'loading', older: 'idle' }));
  it('is empty only when the server says there is no chat', () => {
    assert.equal(run({ type: 'loaded', hasChat: false, more: false }).phase, 'empty');
    assert.equal(run({ type: 'loaded', hasChat: true, more: false }).phase, 'ready');
  });
  it('knows whether older pages exist', () => {
    assert.equal(run({ type: 'loaded', hasChat: true, more: true }).older, 'idle');
    assert.equal(run({ type: 'loaded', hasChat: true, more: false }).older, 'end');
  });
  it('fails, and starts over on a workspace switch', () => {
    assert.equal(run({ type: 'failed' }).phase, 'error');
    assert.deepEqual(run({ type: 'loaded', hasChat: true, more: true }, { type: 'start' }), initialPhase);
  });
});

describe('older pages', () => {
  const ready = { type: 'loaded', hasChat: true, more: true } as const;
  it('loads, then goes idle or reaches the end', () => {
    assert.equal(run(ready, { type: 'older_start' }).older, 'loading');
    assert.equal(run(ready, { type: 'older_start' }, { type: 'older_done', more: true }).older, 'idle');
    assert.equal(run(ready, { type: 'older_start' }, { type: 'older_done', more: false }).older, 'end');
  });
  it('does not start twice, and not when nothing older exists', () => {
    const loading = run(ready, { type: 'older_start' });
    assert.equal(phaseReducer(loading, { type: 'older_start' }), loading);
    const end = run({ type: 'loaded', hasChat: true, more: false }, { type: 'older_start' });
    assert.equal(end.older, 'end');
  });
  it('can retry after an error', () => {
    const failed = run(ready, { type: 'older_start' }, { type: 'older_failed' });
    assert.equal(failed.older, 'error');
    assert.equal(phaseReducer(failed, { type: 'older_start' }).older, 'loading');
  });
  it('ignores a late older result after the chat was replaced', () => {
    assert.deepEqual(run({ type: 'loaded', hasChat: true, more: true }, { type: 'older_done', more: false }).older, 'idle');
  });
});

describe('fresh view and first message', () => {
  it('New chat shows the empty state with nothing above it', () => {
    assert.deepEqual(run({ type: 'loaded', hasChat: true, more: true }, { type: 'fresh' }), { phase: 'empty', older: 'end' });
  });
  it('the first message makes it a ready chat', () => assert.equal(run({ type: 'fresh' }, { type: 'first_message' }).phase, 'ready'));
  it('a later message does not reset the older state', () => {
    const s = run({ type: 'loaded', hasChat: true, more: true });
    assert.equal(phaseReducer(s, { type: 'first_message' }), s);
  });
});

describe('canSend', () => {
  it('is false only while loading', () => {
    assert.equal(canSend({ phase: 'loading', older: 'idle' }), false);
    for (const p of ['ready', 'empty', 'error'] as const) assert.equal(canSend({ phase: p, older: 'idle' }), true);
  });
});
