/** The one active model in words: the chip, the grouped list, the rules about leaving Private, and the pause choices. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveModelView, PickerModel } from '../src/api.ts';
import { announcement, answeringLine, assignmentLines, chipView, groupModels, isCurrent, needsLeaveLocalNote, pauseActions, pauseSentence, rowProblem, rowTags } from '../src/active-model.ts';

const view = (over: Partial<ActiveModelView> = {}): ActiveModelView => ({ mode: 'smart', pin: null, rev: 1, state: 'ok', label: 'Smart', assignments: [], ...over });
const model = (over: Partial<PickerModel> = {}): PickerModel => ({ mode: 'free', connectionId: 'c', providerId: 'p', label: 'Gemini', modelId: 'gemini-flash', ...over });

describe('the chip', () => {
  it('says what really answers here, not just the setting', () => {
    assert.equal(chipView(view()).text, 'Smart');
    assert.equal(chipView(view({ effective: { mode: 'free', modelId: 'm', label: 'Free models', here: 'workspace_mode', note: 'This workspace uses free models' } })).text, 'Free models');
    assert.equal(chipView(view({ pin: { connectionId: 'c', modelId: 'q' }, mode: 'local', label: 'Qwen3 4B · this computer' })).text, 'Qwen3 4B · this computer');
  });

  it('draws a lock and says "Your local model here" when privacy outranks the choice', () => {
    const v = chipView(view({ mode: 'paid', label: 'Paid models', effective: { mode: 'local', modelId: 'q', label: 'Your local model here', here: 'local_only', note: 'Using your local model here' } }));
    assert.equal(v.lock, true);
    assert.equal(v.text, 'Your local model here');
    assert.match(v.full, /Using your local model here/);
  });

  it('warns in words: not responding, paused spending, a gone model, nothing set up', () => {
    assert.equal(chipView(view({ state: 'unhealthy', pin: { connectionId: 'c', modelId: 'm' }, label: 'Gemma' })).warn, 'Not responding');
    const paused = chipView(view({ state: 'budget_paused', mode: 'paid', label: 'Paid models' }));
    assert.equal(paused.text, 'Paid paused');
    assert.match(paused.warn!, /spending limit/);
    assert.match(chipView(view({ state: 'missing' })).warn!, /gone/);
    const none = chipView(view({ state: 'none' }));
    assert.equal(none.text, 'Set up AI');
  });

  it('never shows ids or the word "mode" in the main text', () => {
    for (const v of [view(), view({ mode: 'free', label: 'Free models' }), view({ pin: { connectionId: 'c', modelId: 'qwen3:4b-instruct' }, mode: 'local', label: 'Qwen3 4B · this computer' })]) {
      assert.doesNotMatch(chipView(v).text, /\bmode\b|qwen3:|\bid\b/i);
    }
  });

  it('shows something neutral while loading', () => assert.equal(chipView(null).text, 'Model'));
});

describe('the line beside the message box', () => {
  it('says what answers, or why nothing does', () => {
    assert.equal(answeringLine(view()), 'Answering with Smart');
    assert.equal(answeringLine(view({ mode: 'paid', label: 'Paid models', effective: { mode: 'local', modelId: 'q', label: 'Your local model here', here: 'local_only', note: 'Using your local model here' } })), 'Answering with your local model');
    assert.match(answeringLine(view({ state: 'budget_paused' })), /spending limit/);
    assert.match(answeringLine(view({ state: 'unhealthy', label: 'Gemma' })), /Gemma is not responding/);
    assert.match(answeringLine(view({ state: 'none' })), /No model/);
  });
});

describe('choices', () => {
  it('knows which choice is the current one', () => {
    assert.equal(isCurrent(view(), { mode: 'smart', pin: null }), true);
    assert.equal(isCurrent(view(), { mode: 'free', pin: null }), false);
    const pinned = view({ mode: 'free', pin: { connectionId: 'c', modelId: 'm' } });
    assert.equal(isCurrent(pinned, { mode: 'free', pin: { connectionId: 'c', modelId: 'm' } }), true);
    assert.equal(isCurrent(pinned, { mode: 'free', pin: null }), false);
  });

  it('asks once, in one sentence, only when leaving Private for something online', () => {
    const priv = view({ mode: 'local', label: 'On this computer' });
    assert.equal(needsLeaveLocalNote(priv, { mode: 'free', pin: null }), true);
    assert.equal(needsLeaveLocalNote(priv, { mode: 'smart', pin: null }), true);
    assert.equal(needsLeaveLocalNote(priv, { mode: 'local', pin: { connectionId: 'c', modelId: 'other-local' } }), false);
    assert.equal(needsLeaveLocalNote(view(), { mode: 'paid', pin: null }), false);
  });

  it('announces the result for a screen reader', () => {
    assert.equal(announcement(view({ pin: { connectionId: 'c', modelId: 'm' }, modelName: 'Gemma 3 4B', mode: 'local' })), 'Now using Gemma 3 4B');
    assert.equal(announcement(view()), 'Now using Smart');
  });
});

describe('the list of models', () => {
  const rows = [
    model({ mode: 'local', modelId: 'qwen3:4b-instruct', displayName: 'Qwen3 4B', label: 'Local' }),
    model({ mode: 'paid', modelId: 'claude-sonnet-5', displayName: 'Claude Sonnet 5', label: 'Claude', contextWindow: 200_000, capabilities: ['text', 'vision'] }),
    model({ mode: 'free', modelId: 'gemini-flash', displayName: 'Gemini Flash' }),
    model({ mode: 'free', modelId: 'gemini-flash-2025-01-01', displayName: 'Gemini Flash' }),
  ];

  it('groups by where they run, in the order On this computer, Free online, Paid online, and drops dated copies', () => {
    const g = groupModels(rows);
    assert.deepEqual(g.map((x) => x.title), ['On this computer', 'Free online', 'Paid online']);
    assert.deepEqual(g[1]!.rows.map((r) => r.modelId), ['gemini-flash']);
  });

  it('type-ahead narrows by name or by place and hides empty groups', () => {
    assert.deepEqual(groupModels(rows, 'claude').map((x) => x.title), ['Paid online']);
    assert.deepEqual(groupModels(rows, 'zzz'), []);
  });

  it('tags what a model is good for in words', () => {
    assert.deepEqual(rowTags(rows[1]!), ['Understands images', 'Long conversations']);
    assert.deepEqual(rowTags(rows[0]!), []);
  });

  it('says why a model cannot be used here, or that it is not responding', () => {
    assert.equal(rowProblem(model({ allowedHere: { ok: false, reason: 'local_only' } })), 'This workspace stays on your computer');
    assert.equal(rowProblem(model({ healthy: false })), 'Not responding');
    assert.equal(rowProblem(model()), null);
  });
});

describe('connections set aside for particular work', () => {
  it('Settings says which purposes are assigned elsewhere', () => {
    const v = view({ assignments: [{ connectionId: 'c', label: 'Gemini free', purposes: [{ id: 'research', label: 'Research' }], workspaceIds: [] }, { connectionId: 'd', label: 'Qwen', purposes: [{ id: 'a', label: 'Notes' }, { id: 'b', label: 'Summaries' }], workspaceIds: [] }] });
    assert.deepEqual(assignmentLines(v), ['Research uses Gemini free (your rule)', 'Notes and Summaries use Qwen (your rule)']);
    assert.deepEqual(assignmentLines(view()), []);
  });
});

describe('when the chosen model cannot answer a chat message', () => {
  it('offers choices, with one-message Auto first and never an automatic switch', () => {
    const a = pauseActions(['try_auto_once', 'wait', 'switch_task_to_free', 'choose_model']);
    assert.deepEqual(a.map((x) => x.id), ['try_auto_once', 'wait', 'switch_task_to_free', 'choose_model']);
    assert.equal(a[0]!.primary, true);
    assert.equal(a.filter((x) => x.primary).length, 1);
  });
  it('says why in a sentence', () => {
    assert.match(pauseSentence('budget_exhausted'), /spending limit/);
    assert.match(pauseSentence('no_eligible_connection', { reason: 'pin_missing_capability', detail: '' }), /cannot do what/);
    assert.match(pauseSentence('no_eligible_connection'), /not answering/);
  });
});
