/**
 * streamReply adapts the backend chat SSE stream to a consumer: every event
 * goes to the chat UI, delta text goes to the voice reply. A turn that ends in
 * `error` or `pause` (no answer) is a failure, so voice plays its error cue.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatEvent } from '../src/api.ts';
import { streamReply } from '../src/chat-turn.ts';

async function* events(...evs: ChatEvent[]): AsyncGenerator<ChatEvent> {
  for (const e of evs) yield e;
}
const routing: ChatEvent = { type: 'routing', connectionId: 'c', providerId: 'ollama', modelId: 'qwen3:4b', mode: 'local' };
const done: ChatEvent = { type: 'done', messageId: 'm', modelId: 'qwen3:4b', connectionId: 'c', stopReason: 'end_turn' };

describe('streamReply', () => {
  it('forwards delta text and reports every event', async () => {
    const text: string[] = [];
    const seen: string[] = [];
    await streamReply(events(routing, { type: 'delta', text: 'Hel' }, { type: 'delta', text: 'lo.' }, done), {
      onText: (t) => text.push(t),
      onEvent: (e) => seen.push(e.type),
    });
    assert.deepEqual(text, ['Hel', 'lo.']);
    assert.deepEqual(seen, ['routing', 'delta', 'delta', 'done']);
  });

  it('an error event fails the turn with its message', async () => {
    await assert.rejects(
      streamReply(events(routing, { type: 'error', message: 'model not found' }), { onText: () => {} }),
      /model not found/,
    );
  });

  it('a pause (no eligible connection, budget) fails the turn with the reason', async () => {
    await assert.rejects(
      streamReply(events({ type: 'pause', reason: 'no_eligible_connection', options: ['wait'] }), { onText: () => {} }),
      /No model is available/,
    );
  });

  it('a stream that ends without done is a failure, not a silent success', async () => {
    await assert.rejects(streamReply(events(routing, { type: 'delta', text: 'cut' }), { onText: () => {} }), /ended early/);
  });
});

describe('explainPause', () => {
  it('turns an OpenAI quota failure into plain words with the likely fix', async () => {
    const { explainPause } = await import('../src/chat-turn.ts');
    const text = explainPause({
      type: 'pause', reason: 'no_eligible_connection', options: ['wait', 'switch_task_to_local', 'switch_task_to_paid'],
      cause: { classification: 'quota_exhausted', message: 'You exceeded your current quota', providerId: 'openai', modelId: 'gpt-5-mini' },
    });
    assert.match(text, /gpt-5-mini/);
    assert.match(text, /no remaining quota|out of quota/i);
    assert.match(text, /API credit/i, 'OpenAI API needs prepaid credit; a ChatGPT subscription does not cover it');
    assert.match(text, /use a local model/i);
    assert.doesNotMatch(text, /switch_task_to_|no_eligible_connection/, 'no internal codes');
  });

  it('explains other failures and a pause with nothing configured', async () => {
    const { explainPause } = await import('../src/chat-turn.ts');
    assert.match(explainPause({ type: 'pause', reason: 'no_eligible_connection', options: ['wait'], cause: { classification: 'authentication_failure', message: 'bad key', providerId: 'anthropic', modelId: 'claude' } }), /key was rejected/i);
    assert.match(explainPause({ type: 'pause', reason: 'no_eligible_connection', options: ['wait'] }), /no model .* available/i);
    assert.match(explainPause({ type: 'pause', reason: 'budget_exhausted', options: ['wait'] }), /budget/i);
  });
});
