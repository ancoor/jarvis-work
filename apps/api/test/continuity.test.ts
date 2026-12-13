/** Switch continuity (docs/architecture/active-model.md section 3): detect a switch, one continue note, one marker, the right window. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { StoredMessage } from '@jarvis/database';
import { CONTINUE_NOTE, chatWindow, isSwitch, lastAnswerModel, markerRow, needsMarker, withContinueNote } from '../src/continuity.ts';
import { choiceLabel, friendlyModelName, switchedText } from '../src/model-label.ts';

const row = (r: Partial<StoredMessage> & Pick<StoredMessage, 'role'>): StoredMessage => ({ id: Math.random().toString(), content: [{ type: 'text', text: 'x' }], trust: 'user', createdAt: '', ...r });

describe('switch detection', () => {
  it('a different model than the last answer is a switch; the same, or unknown history, is not', () => {
    assert.equal(isSwitch('gemma', 'qwen'), true);
    assert.equal(isSwitch('qwen', 'qwen'), false);
    assert.equal(isSwitch(undefined, 'qwen'), false, 'rows from before model tracking give no false switch');
    assert.equal(isSwitch('qwen', undefined), false);
  });

  it('reads the model from the last assistant answer, skipping markers and the owner', () => {
    const rows = [row({ role: 'assistant', modelId: 'a' }), row({ role: 'user' }), row({ role: 'system', kind: 'model_changed', modelId: 'zzz' })];
    assert.equal(lastAnswerModel(rows), 'a');
    assert.equal(lastAnswerModel([row({ role: 'user' })]), undefined);
  });
});

describe('the continue note', () => {
  it('is added only after a switch, and says not to introduce itself', () => {
    assert.equal(withContinueNote('You are JARVIS.', false), 'You are JARVIS.');
    const s = withContinueNote('You are JARVIS.', true);
    assert.ok(s.endsWith(CONTINUE_NOTE));
    assert.match(CONTINUE_NOTE, /do not introduce yourself/i);
  });

  it('applies once: the next request, whose last answer came from the new model, is not a switch', () => {
    let rows = [row({ role: 'user' }), row({ role: 'assistant', modelId: 'gemma' })];
    assert.equal(isSwitch(lastAnswerModel(rows), 'qwen'), true);
    rows = [...rows, row({ role: 'user' }), row({ role: 'assistant', modelId: 'qwen' }), row({ role: 'user' })];
    assert.equal(isSwitch(lastAnswerModel(rows), 'qwen'), false);
    assert.equal(isSwitch(lastAnswerModel(rows), 'claude'), true, 'and again if yet another model comes next');
  });
});

describe('the marker', () => {
  it('reads as the quiet line and keeps what is needed to explain it', () => {
    const m = markerRow({ fromModelId: 'gemma', toModelId: 'qwen3:4b-instruct', toLabel: 'Qwen3 4B', mode: 'local' });
    assert.equal(m.role, 'system');
    assert.equal(m.kind, 'model_changed');
    assert.equal(m.content[0]!.text, 'Switched to Qwen3 4B. Continuing from where we were.');
    assert.equal(m.meta.toModelId, 'qwen3:4b-instruct');
  });

  it('is not written twice for the same switch', () => {
    const marker = row({ role: 'system', kind: 'model_changed', meta: { toModelId: 'qwen' } });
    assert.equal(needsMarker([row({ role: 'assistant', modelId: 'gemma' }), marker], 'qwen'), false);
    assert.equal(needsMarker([row({ role: 'assistant', modelId: 'gemma' }), marker], 'claude'), true);
    assert.equal(needsMarker([row({ role: 'assistant', modelId: 'gemma' })], 'qwen'), true);
  });
});

describe('the memory to plan the history around', () => {
  it('a pinned model is exact, so a small model is never overflowed by the mode guess', () => {
    assert.equal(chatWindow({ pinned: true, contextWindow: 8_192, floor: 16_000 }), 8_192);
    assert.equal(chatWindow({ pinned: true, contextWindow: 1_000_000, floor: 4_096 }), 200_000);
  });
  it('Auto keeps the mode guess as a floor that the real smallest window can only raise', () => {
    assert.equal(chatWindow({ pinned: false, minContextWindow: 4_096, floor: 16_000 }), 16_000);
    assert.equal(chatWindow({ pinned: false, minContextWindow: 128_000, floor: 16_000 }), 128_000);
    assert.equal(chatWindow({ pinned: false, floor: 4_096 }), 4_096);
  });
});

describe('plain names', () => {
  it('turns model ids into names an owner reads', () => {
    assert.equal(friendlyModelName('qwen3:4b-instruct'), 'Qwen3 4B');
    assert.equal(friendlyModelName('claude-sonnet-5-20260101'), 'Claude Sonnet 5');
    assert.equal(friendlyModelName('gemma-3-4b-it'), 'Gemma 3 4B');
    assert.equal(friendlyModelName('gpt-5-mini'), 'GPT-5 Mini');
    assert.equal(friendlyModelName('opus'), 'Opus');
    assert.equal(friendlyModelName('C:\\Users\\ancoo\\AppData\\Local\\JARVIS\\models\\qwen3 4B Instruct.gguf'), 'Qwen3 4B', 'a local model file is named by its file');
    assert.equal(friendlyModelName('/home/me/models/gemma-3-4b-it-q4.gguf'), 'Gemma 3 4B');
    assert.equal(friendlyModelName('models/gemini-2.5-flash'), 'Gemini 2.5 Flash');
  });
  it('labels the choice for the chip', () => {
    assert.equal(choiceLabel({ mode: 'smart' }), 'Smart');
    assert.equal(choiceLabel({ mode: 'free' }), 'Free models');
    assert.equal(choiceLabel({ mode: 'local', modelId: 'qwen3:4b-instruct' }), 'Qwen3 4B · this computer');
    assert.equal(choiceLabel({ mode: 'paid', modelId: 'claude-sonnet-5' }), 'Claude Sonnet 5');
    assert.equal(switchedText('Qwen3 4B'), 'Switched to Qwen3 4B. Continuing from where we were.');
  });
});
