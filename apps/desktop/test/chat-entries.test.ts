import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatHistoryItem } from '../src/api.ts';
import { addCompactLine, applyHandoff, applyManualHandoff, dropCompactLine, fromHistoryItem, fromPage, markCompacting, messageCount, prependPage, type Entry } from '../src/chat/entries.ts';

const item = (id: string, role: ChatHistoryItem['role'], text: string, extra: Partial<ChatHistoryItem> = {}): ChatHistoryItem =>
  ({ id, conversationId: 'c1', role, content: [{ type: 'text', text }], createdAt: '2026-12-10T10:00:00Z', ...extra });
const e = (key: string, role: Entry['role'], extra: Partial<Entry> = {}): Entry => ({ key, conversationId: 'c1', role, text: key, ...extra });

describe('fromHistoryItem', () => {
  it('maps messages, model lines and handoff seams', () => {
    assert.equal(fromHistoryItem(item('a', 'user', 'hi'))?.role, 'user');
    assert.equal(fromHistoryItem(item('b', 'system', 'Switched to Smart.', { kind: 'model_changed' }))?.role, 'marker');
    const h = fromHistoryItem(item('c', 'system', 'x', { kind: 'handoff', meta: { summary: 'S' } }));
    assert.deepEqual([h?.role, h?.summary], ['handoff', 'S']);
  });
  it('hides rows the transcript does not show', () => {
    assert.equal(fromHistoryItem(item('d', 'system', 'old summary', { kind: 'summary' })), null);
    assert.equal(fromHistoryItem(item('e', 'tool', 'x')), null);
  });
  it('shows an attachment-only message as such', () => {
    assert.equal(fromHistoryItem({ ...item('f', 'user', ''), content: [{ type: 'image' }] })?.text, '[attachment]');
  });
});

describe('prependPage', () => {
  it('puts an older page above what is held', () => {
    const held = fromPage([item('m3', 'user', 'c'), item('m4', 'assistant', 'd')]);
    const next = prependPage(held, [item('m1', 'user', 'a'), item('m2', 'assistant', 'b')]);
    assert.deepEqual(next.map((x) => x.id), ['m1', 'm2', 'm3', 'm4']);
  });
  it('drops rows already held, and returns the same list when nothing is new', () => {
    const held = fromPage([item('m2', 'assistant', 'b'), item('m3', 'user', 'c')]);
    assert.deepEqual(prependPage(held, [item('m1', 'user', 'a'), item('m2', 'assistant', 'b')]).map((x) => x.id), ['m1', 'm2', 'm3']);
    assert.equal(prependPage(held, [item('m2', 'assistant', 'b')]), held);
  });
  it('drops a repeated id inside one page', () => {
    assert.deepEqual(fromPage([item('a', 'user', 'x'), item('a', 'user', 'x')]).length, 1);
  });
});

describe('applyHandoff', () => {
  it('puts the seam above the message that triggered it and moves that turn into the new part', () => {
    const live = [e('old-u', 'user'), e('old-a', 'assistant'), e('u', 'user'), e('a', 'assistant', { pending: true, compacting: true })];
    const out = applyHandoff(live, { conversationId: 'c2', summary: 'S' });
    assert.deepEqual(out.map((x) => x.role), ['user', 'assistant', 'handoff', 'user', 'assistant']);
    assert.deepEqual(out.map((x) => x.conversationId), ['c1', 'c1', 'c2', 'c2', 'c2']);
    assert.equal(out[2]!.summary, 'S');
    assert.equal(out[3]!.moved, true);
    assert.equal(out[4]!.compacting, false);
  });
  it('works for the first turn of a chat', () => {
    const out = applyHandoff([e('u', 'user'), e('a', 'assistant')], { conversationId: 'c2', summary: '' });
    assert.deepEqual(out.map((x) => x.role), ['handoff', 'user', 'assistant']);
  });
});

describe('markCompacting', () => {
  it('shows progress only for a waiting answer with no text yet', () => {
    const waiting = [e('u', 'user'), e('a', 'assistant', { pending: true, text: '' })];
    assert.equal(markCompacting(waiting, true)[1]!.compacting, true);
    const talking = [e('u', 'user'), e('a', 'assistant', { pending: true, text: 'Hi' })];
    assert.equal(markCompacting(talking, true)[1]!.compacting, undefined);
  });
  it('turns it off again', () => {
    const on = [e('a', 'assistant', { compacting: true })];
    assert.equal(markCompacting(on, false)[0]!.compacting, false);
  });
});

describe('messageCount', () => it('counts only user and assistant rows', () => assert.equal(messageCount([e('u', 'user'), e('m', 'marker'), e('h', 'handoff'), e('a', 'assistant')]), 2)));

describe('manual compaction entries', () => {
  const chat = [e('u1', 'user'), e('a1', 'assistant')];
  it('adds the live line at the end, once', () => {
    const t = addCompactLine(addCompactLine(chat));
    assert.deepEqual(t.map((x) => x.key), ['u1', 'a1', 'manual-compact']);
    assert.equal(t[2]!.compacting, true);
    assert.equal(t[2]!.text, '');
  });
  it('takes the line away when it fails, nothing else changes', () => {
    assert.deepEqual(dropCompactLine(addCompactLine(chat)), chat);
  });
  it('turns the line into a seam at the end, marked as the owner\'s', () => {
    const t = applyManualHandoff(addCompactLine(chat), { conversationId: 'c2', summary: 'S' });
    assert.deepEqual(t.map((x) => x.role), ['user', 'assistant', 'handoff']);
    assert.deepEqual([t[2]!.manual, t[2]!.summary, t[2]!.conversationId], [true, 'S', 'c2']);
  });
  it('knows a stored seam was compacted by the owner', () => {
    const h = (reason: string) => fromHistoryItem(item('h', 'system', 'handoff', { kind: 'handoff', meta: { summary: 'S', reason } }));
    assert.equal(h('manual')?.manual, true);
    assert.equal(h('context_full')?.manual, undefined);
  });
});
