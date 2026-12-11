import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatCurrent, ChatListItem } from '../src/api.ts';
import { CARRIED_SENTENCE, CARRIED_SENTENCE_MANUAL, infoView } from '../src/chat/info.ts';
import { hasOtherChats, moveCursor, rowView } from '../src/chat/chat-list.ts';

const now = new Date(2026, 11, 10, 15, 0);
const iso = (d: number, h: number) => new Date(2026, 11, d, h, 5).toISOString();
const base: ChatCurrent = { conversationId: 'c1', startedAt: iso(9, 14), segmentStartedAt: iso(9, 14), origin: 'fresh', segments: 1, messages: 12, privateChat: false };

describe('infoView', () => {
  it('is null when there is no chat', () => {
    assert.equal(infoView(null, now), null);
    assert.equal(infoView({ ...base, conversationId: null, startedAt: null }, now), null);
  });
  it('describes a fresh chat without a summary', () => {
    const v = infoView(base, now)!;
    assert.deepEqual([v.status, v.messages, v.carried, v.continued, v.started.text], ['fresh', '12 messages', null, null, 'Yesterday, 14:05']);
  });
  it('describes a carried-over chat with its sentence, summary and date', () => {
    const v = infoView({ ...base, origin: 'handoff', segments: 3, messages: 142, segmentStartedAt: iso(10, 9), handoff: { at: iso(10, 9), reason: 'context_full', summary: 'S' } }, now)!;
    assert.equal(v.status, 'continued');
    assert.deepEqual(v.carried, { sentence: CARRIED_SENTENCE, summary: 'S' });
    assert.equal(v.continued?.text, 'Today, 09:05');
    assert.equal(v.messages, '142 messages');
  });
  it('says "You compacted this chat" when the owner did it', () => {
    const v = infoView({ ...base, origin: 'handoff', segments: 2, messages: 20, segmentStartedAt: iso(10, 9), handoff: { at: iso(10, 9), reason: 'manual', summary: 'S' } }, now)!;
    assert.equal(v.carried?.sentence, CARRIED_SENTENCE_MANUAL);
    assert.equal(CARRIED_SENTENCE_MANUAL, 'You compacted this chat.');
  });
  it('uses plain words, none of the internal ones', () => {
    assert.doesNotMatch(CARRIED_SENTENCE, /handoff|handed|context|token|memory|segment/i);
  });
  it('carries Private', () => assert.equal(infoView({ ...base, privateChat: true }, now)!.privateChat, true));
});

const c = (id: string, extra: Partial<ChatListItem> = {}): ChatListItem => ({ id, title: 'Trip', preview: 'p', startedAt: iso(9, 9), lastActivityAt: iso(10, 14), parts: 2, messages: 42, privateChat: false, ...extra });

describe('rowView', () => {
  it('builds the accessible name from title, date, counts, private and current', () => {
    const r = rowView(c('a', { privateChat: true }), 'a', now);
    assert.equal(r.label, 'Trip. Today, 14:05. 42 messages. Private. Current.');
    assert.equal(r.current, true);
  });
  it('never shows an empty title', () => assert.equal(rowView(c('a', { title: '  ' }), null, now).title, 'Untitled chat'));
});

describe('hasOtherChats', () => {
  it('does not count the current chat alone', () => {
    assert.equal(hasOtherChats([c('a')], 'a'), false);
    assert.equal(hasOtherChats([c('a'), c('b')], 'a'), true);
    assert.equal(hasOtherChats([c('a')], null), true);
    assert.equal(hasOtherChats([], null), false);
  });
});

describe('moveCursor', () => {
  it('moves by one, by five, and to the ends, staying inside the list', () => {
    assert.equal(moveCursor('ArrowDown', 0, 3), 1);
    assert.equal(moveCursor('ArrowDown', 2, 3), 2);
    assert.equal(moveCursor('ArrowUp', 0, 3), 0);
    assert.equal(moveCursor('PageDown', 1, 30), 6);
    assert.equal(moveCursor('PageUp', 3, 30), 0);
    assert.equal(moveCursor('Home', 9, 30), 0);
    assert.equal(moveCursor('End', 0, 30), 29);
  });
  it('ignores other keys and an empty list', () => {
    assert.equal(moveCursor('a', 0, 3), null);
    assert.equal(moveCursor('ArrowDown', 0, 0), null);
  });
});
