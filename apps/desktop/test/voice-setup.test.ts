/**
 * Voice setup view model (P3-04, ADR-0007): turns the sidecar's enrollment
 * messages into what the setup panel shows.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { VoiceEnrollBody } from '@jarvis/voice';
import { applyEnroll, promptText, type SetupView } from '../src/voice-setup.ts';

const sentence: VoiceEnrollBody = { status: 'prompt', prompt: { kind: 'sentence', text: 'The quick brown fox.', step: 1, total: 8 } };

describe('applyEnroll', () => {
  it('shows the prompt and progress', () => {
    const v = applyEnroll({ phase: 'idle' }, sentence);
    assert.equal(v.phase, 'prompt');
    if (v.phase === 'prompt') assert.equal(promptText(v.prompt), 'Read aloud: The quick brown fox.');
  });

  it('names the wake takes', () => {
    assert.equal(promptText({ kind: 'wake', text: 'Hey Jarvis', step: 5, total: 8, take: 2 }), 'Say "Hey Jarvis" (take 2)');
  });

  it('keeps what was heard when a take is accepted, and the reason when it must be retried', () => {
    const next: VoiceEnrollBody = { status: 'prompt', prompt: { kind: 'sentence', text: 'Next.', step: 2, total: 8 }, result: { status: 'accepted', heard: 'the quick brown fox' } };
    const v = applyEnroll(applyEnroll({ phase: 'idle' }, sentence), next);
    assert.deepEqual(v.phase === 'prompt' && v.note, { tone: 'ok', text: 'Heard: "the quick brown fox"' });
    const retry: VoiceEnrollBody = { status: 'prompt', prompt: { kind: 'sentence', text: 'Next.', step: 2, total: 8 }, result: { status: 'retry', reason: 'Please read the whole line, a little longer.' } };
    const r = applyEnroll(v, retry);
    assert.deepEqual(r.phase === 'prompt' && r.note, { tone: 'retry', text: 'Please read the whole line, a little longer.' });
  });

  it('flags a weak take without blocking the flow', () => {
    const body: VoiceEnrollBody = { status: 'prompt', prompt: { kind: 'wake', text: 'Hey Jarvis', step: 7, total: 8, take: 4 }, result: { status: 'accepted', heard: 'hey', weak: true } };
    const v = applyEnroll({ phase: 'idle' }, body);
    assert.match(v.phase === 'prompt' ? v.note?.text ?? '' : '', /barely|weak|not clear/i);
  });

  it('moves through training to done, and reports errors', () => {
    let v: SetupView = applyEnroll({ phase: 'idle' }, { status: 'training' });
    assert.equal(v.phase, 'training');
    v = applyEnroll(v, { status: 'done', threshold: 0.68, weak_takes: 0 });
    assert.deepEqual(v, { phase: 'done', threshold: 0.68, weakTakes: 0 });
    assert.deepEqual(applyEnroll(v, { status: 'error', message: 'disk full' }), { phase: 'error', message: 'disk full' });
  });
});
