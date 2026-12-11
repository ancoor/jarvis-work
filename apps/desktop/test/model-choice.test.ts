/** Model list helpers: dated copies are hidden, and the answer badge names the tier Smart chose. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickerModels, routingBadge } from '../src/model-choice.ts';

describe('pickerModels', () => {
  it('hides dated snapshots when the undated alias is listed, keeping lone snapshots', () => {
    const m = (modelId: string) => ({ mode: 'free' as const, connectionId: 'c', providerId: 'openai', label: 'ChatGPT', modelId });
    const ids = pickerModels([m('gpt-5-mini'), m('gpt-5-mini-2025-08-07'), m('o3'), m('o3-2025-04-16'), m('gpt-4.1-2025-04-14')]).map((x) => x.modelId);
    assert.deepEqual(ids, ['gpt-5-mini', 'o3', 'gpt-4.1-2025-04-14']);
  });
});

describe('routingBadge', () => {
  it('names the concrete tier Smart chose and why', () => {
    assert.equal(routingBadge({ mode: 'free', providerId: 'openai', modelId: 'gpt-5-mini' }), 'free · openai · gpt-5-mini');
    assert.equal(
      routingBadge({ mode: 'paid', providerId: 'anthropic', modelId: 'claude', smart: { level: 'complex', reasons: ['design', 'long message'] } }),
      'Smart → paid · anthropic · claude (complex: design, long message)',
    );
    assert.equal(routingBadge({ mode: 'free', providerId: 'openai', modelId: 'm', smart: { level: 'simple', reasons: [] } }), 'Smart → free · openai · m (simple)');
  });
});
