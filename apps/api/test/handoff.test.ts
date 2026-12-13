/** Chat continuity rules (docs/design/CHAT-CONTINUITY.md): pure, tested apart from the route. */
import { contextUsage, outputTokensFor } from '../src/chat-budget.ts';
import { tryLockChat } from '../src/chat-handoff.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { StoredMessage } from '@jarvis/database';
import {
  AFTER_HANDOFF_MAX, CARRY_MESSAGES, HANDOFF_THRESHOLD, SUMMARY_MAX_TOKENS, buildDigest, buildSegmentContext, carriedFrom, carriedTail, decideHandoff,
  decodeCursor, encodeCursor, handoffRow, summaryOrDigest, summaryRequestText, usableInputBudget, withSummarySection,
} from '../src/handoff.ts';
import { messageTokens } from '../src/context-fit.ts';

let n = 0;
const row = (role: StoredMessage['role'], text: string, extra: Partial<StoredMessage> = {}): StoredMessage => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, role, content: [{ type: 'text', text }], trust: 'user', createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), ...extra,
});
const chat = (rows: StoredMessage[]) => rows.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
const turns = (count: number, size = 100): StoredMessage[] => Array.from({ length: count }, (_, i) => row(i % 2 === 0 ? 'user' : 'assistant', `${i}: ${'x'.repeat(size * 4)}`));

describe('usableInputBudget', () => {
  it('is the window minus the answer room, the system prompt and a margin, never negative', () => {
    assert.equal(usableInputBudget(4096, 1024, 100), 4096 - 1024 - 100 - 200);
    assert.equal(usableInputBudget(1000, 900, 900), 0);
  });
});

describe('decideHandoff', () => {
  const budget = 3000;
  const decide = (own: StoredMessage[], newText = 'next', b = budget) => {
    const newMessage = { role: 'user' as const, content: [{ type: 'text' as const, text: newText }] };
    return decideHandoff({ messages: [...chat(own), newMessage], newMessage, ownTurns: chat(own), budgetTokens: b });
  };
  it('does nothing below 75% of the budget', () => {
    const d = decide(turns(10));
    assert.equal(d.handoff, false);
    assert.equal(d.why, 'below_threshold');
    assert.ok(d.ratio < HANDOFF_THRESHOLD);
  });
  it('hands off at or above 75% and uses the same token estimate as fitHistory', () => {
    const own = turns(22);
    const d = decide(own);
    assert.equal(d.handoff, true);
    assert.equal(d.used, own.reduce((t, m) => t + messageTokens({ role: 'user', content: m.content }), 0) + messageTokens({ role: 'user', content: [{ type: 'text', text: 'next' }] }));
    assert.ok(d.ratio >= HANDOFF_THRESHOLD);
  });
  it('triggers exactly at the threshold', () => {
    const own = turns(2, 100);
    const used = [...own].reduce((t, m) => t + messageTokens({ role: 'user', content: m.content }), 0) + messageTokens({ role: 'user', content: [{ type: 'text', text: 'next' }] });
    assert.equal(decide(own, 'next', Math.floor(used / HANDOFF_THRESHOLD)).ratio >= HANDOFF_THRESHOLD, true);
    assert.equal(decide(own, 'next', Math.ceil(used / HANDOFF_THRESHOLD) + 1).handoff, false);
  });
  it('does not hand off when carrying over would not make the next segment smaller', () => {
    const big = turns(6, 450); // four carried messages alone are over half the budget
    const d = decide(big, 'next', 3000);
    assert.equal(d.handoff, false);
    assert.equal(d.why, 'would_not_help');
    assert.ok(4 * 450 + SUMMARY_MAX_TOKENS > AFTER_HANDOFF_MAX * 3000);
  });
  it('does not hand off a segment with almost nothing of its own to summarize', () => {
    assert.equal(decide([row('user', 'y'.repeat(12_000))], 'next', 3000).why, 'nothing_to_summarize');
  });
});

describe('carried tail and segment context', () => {
  it('carries the last four user and assistant messages, never markers', () => {
    const rows = [...turns(8), row('system', 'switched', { kind: 'model_changed' })];
    const tail = carriedTail(rows);
    assert.equal(tail.length, CARRY_MESSAGES);
    assert.deepEqual(tail.map((m) => m.id), rows.slice(4, 8).map((m) => m.id));
  });
  it('a handed-off segment is summary + carried tail + own messages; markers are not sent', () => {
    const old = turns(8);
    const tail = carriedTail(old);
    const marker = row('system', 'divider', { kind: 'handoff', meta: { summary: 'They plan a trip.', fromConversationId: 'c1', carryFromMessageId: tail[0]!.id } });
    const own = [marker, row('user', 'new question'), row('system', 'switched', { kind: 'model_changed' }), row('assistant', 'new answer')];
    const carried = carriedFrom(marker, old);
    assert.deepEqual(carried.map((m) => m.id), tail.map((m) => m.id));
    const ctx = buildSegmentContext(own, carried);
    assert.equal(ctx.summary, 'They plan a trip.');
    assert.equal(ctx.messages.length, 4 + 2);
    assert.equal((ctx.messages.at(-2)!.content as { text: string }[])[0]!.text, 'new question');
    assert.match(withSummarySection('SYS', ctx.summary), /^SYS\n\nSummary of the earlier conversation:\nThey plan a trip\.$/);
  });
  it('a fresh segment has no summary and no carried messages even if some are offered', () => {
    const ctx = buildSegmentContext(turns(2), turns(4));
    assert.equal(ctx.summary, '');
    assert.equal(ctx.messages.length, 2);
    assert.equal(withSummarySection('SYS', ''), 'SYS');
  });
  it('an unknown carry id carries nothing', () => {
    assert.deepEqual(carriedFrom(row('system', 'd', { kind: 'handoff', meta: { carryFromMessageId: 'nope' } }), turns(4)), []);
    assert.deepEqual(carriedFrom(undefined, turns(4)), []);
  });
  it('the marker row holds the summary, reason, origin and carry point', () => {
    const r = handoffRow({ summary: 'S', fromConversationId: 'abc', carryFromMessageId: 'm1' });
    assert.equal(r.kind, 'handoff');
    assert.equal(r.role, 'system');
    assert.deepEqual(r.meta, { reason: 'context_full', summary: 'S', fromConversationId: 'abc', carryFromMessageId: 'm1' });
  });
});

describe('manual handoff pieces', () => {
  it('the marker row can carry the reason manual; the default stays context_full', () => {
    assert.equal(handoffRow({ summary: 'S', fromConversationId: 'a', reason: 'manual' }).meta.reason, 'manual');
    assert.equal(handoffRow({ summary: 'S', fromConversationId: 'a' }).meta.reason, 'context_full');
  });
  it('one lock per chat: a second take fails until the first is released', () => {
    const r = tryLockChat('chat-lock-test');
    assert.ok(r);
    assert.equal(tryLockChat('chat-lock-test'), undefined);
    assert.ok(tryLockChat('another-chat'));
    r!();
    const again = tryLockChat('chat-lock-test');
    assert.ok(again);
    again!();
  });
  it('contextUsage counts system + messages against window minus the answer room, and a missing window gives the floor', () => {
    const msgs = [{ role: 'user' as const, content: 'x'.repeat(400) }, { role: 'assistant' as const, content: 'y'.repeat(400) }];
    const u = contextUsage({ windowTokens: 4096, outputTokens: 1024, system: 'z'.repeat(40), messages: msgs });
    assert.equal(u.usableTokens, 4096 - 1024 - 200);
    assert.equal(u.usedTokens, 10 + 2 * (100 + 4));
    assert.equal(u.ratio, u.usedTokens / u.usableTokens);
    assert.equal(outputTokensFor(4096), 1024);
    assert.equal(outputTokensFor(1_000_000), 4096);
  });
});

describe('digest and summary fallback', () => {
  it('is deterministic: the first request, then the latest exchanges, each trimmed', () => {
    const rows = [row('user', 'Plan my Japan trip'), ...turns(12, 200)];
    const d = buildDigest(rows);
    assert.equal(d, buildDigest(rows));
    assert.match(d, /It began with:\nUser: Plan my Japan trip/);
    assert.ok(d.length < 3000, `short (${d.length})`);
    assert.equal(d.split('\n').filter((l) => /^(User|JARVIS): /.test(l)).length, 1 + 6);
  });
  it('keeps an earlier summary when one exists', () => {
    assert.match(buildDigest(turns(2), 'Earlier they chose Kyoto.'), /Before that: Earlier they chose Kyoto\./);
  });
  it('uses the model text, or the digest when the text is empty or missing', () => {
    assert.deepEqual(summaryOrDigest('  A summary. ', turns(2)), { summary: 'A summary.', fallback: false });
    assert.equal(summaryOrDigest('   ', turns(2)).fallback, true);
    assert.equal(summaryOrDigest(undefined, turns(2)).fallback, true);
  });
  it('asks the model to summarize only what fits, newest first, trimming long messages', () => {
    const t = summaryRequestText(turns(40, 100), '', 500);
    assert.ok(t.length < 500 * 4 + 400);
    assert.match(t, /39: /);
    assert.doesNotMatch(t, /\n0: /);
  });
});

describe('cursor', () => {
  it('round-trips microsecond timestamps and ids', () => {
    const c = { ts: '2026-12-10T08:15:30.123456Z', id: '0192f3aa-1111-7222-8333-444455556666' };
    assert.deepEqual(decodeCursor(encodeCursor(c)), c);
  });
  it('rejects anything that is not a cursor', () => {
    for (const bad of ['', 'not base64 !!', Buffer.from('a|b').toString('base64url'), Buffer.from('2026-12-10T08:15:30Z|x').toString('base64url'), Buffer.from("2026-12-10T08:15:30Z|0192f3aa-1111-7222-8333-444455556666|extra").toString('base64url')]) {
      assert.equal(decodeCursor(bad), undefined, bad);
    }
  });
});
