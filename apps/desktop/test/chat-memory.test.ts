import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, type ChatContext } from '../src/api.ts';
import { clampRatio, compactedAnnouncement, compactFailure, conflictCode, isSendBusy, compactGate, formatSize, hasWindow, levelOf, memView } from '../src/chat/memory.ts';

const ctx = (o: Partial<ChatContext> = {}): ChatContext => ({
  windowTokens: 128_000, usableTokens: 110_000, usedTokens: 48_000, ratio: 48_000 / 110_000, handoffAt: 0.75, modelId: 'smart', modelLabel: 'Smart', estimated: true, canHandOff: true, ...o,
});

describe('formatSize', () => {
  it('shows plain numbers under a thousand, whole K up to 999K, then M', () => {
    assert.deepEqual([0, 800, 999].map(formatSize), ['0', '800', '999']);
    assert.deepEqual([1000, 42_000, 42_499, 42_500, 128_000, 999_400].map(formatSize), ['1K', '42K', '42K', '43K', '128K', '999K']);
    assert.deepEqual([999_500, 1_000_000, 1_048_576, 1_500_000, 2_040_000].map(formatSize), ['1M', '1M', '1M', '1.5M', '2M']);
  });
  it('never shows nonsense for bad input', () => {
    assert.deepEqual([NaN, -5, Infinity].map(formatSize), ['0', '0', '0']);
  });
});

describe('levels', () => {
  it('switches at 60, 75 and 95 percent', () => {
    assert.deepEqual([0, 0.59, 0.6, 0.74, 0.75, 0.94, 0.95, 1].map(levelOf), ['calm', 'calm', 'info', 'info', 'warn', 'warn', 'full', 'full']);
  });
  it('clamps a ratio past full (a smaller model) and a bad one', () => {
    assert.deepEqual([clampRatio(1.7), clampRatio(-1), clampRatio(NaN)], [1, 0, 0]);
    assert.equal(levelOf(1.7), 'full');
  });
});

describe('memView', () => {
  it('draws the bar against the whole memory, so the words and the picture agree', () => {
    const v = memView(ctx());
    assert.deepEqual([v.words, v.short, v.percent, v.level, v.over], ['About 48K of 128K used', '48K of 128K', 38, 'calm', false]);
    assert.equal(v.fill, 37.5);
    assert.ok(Math.abs(v.reserveFrom - 85.9375) < 0.001);
    assert.ok(Math.abs(v.tick - 64.453125) < 0.001);
  });
  it('88K of 128K reads about 69 percent of the bar, past the mark, and says so', () => {
    const v = memView(ctx({ usedTokens: 88_000, ratio: 0.8 }));
    assert.deepEqual([Math.round(v.fill), v.level, v.fill > v.tick], [69, 'warn', true]);
    assert.doesNotMatch(v.sentence, /nearly full/i);
  });
  it('keeps the level on the usable part: 70K is still filling, below the mark', () => {
    const v = memView(ctx({ usedTokens: 70_000, ratio: 70 / 110 }));
    assert.deepEqual([v.level, v.fill < v.tick], ['info', true]);
  });
  it('puts the mark at the handoff share of the usable part', () => {
    assert.equal(memView(ctx({ windowTokens: 100_000, usableTokens: 100_000, handoffAt: 0.5 })).tick, 50);
    assert.equal(memView(ctx({ handoffAt: 0 })).tick, memView(ctx()).tick);
    assert.equal(memView(ctx({ windowTokens: 100_000, usableTokens: 100_000 })).reserveFrom, 100);
  });
  it('drops "About" when the numbers are exact', () => {
    assert.equal(memView(ctx({ estimated: false })).words, '48K of 128K used');
  });
  it('explains the shaded end and the mark, in the model name', () => {
    assert.equal(memView(ctx()).explain, 'Smart’s memory for this chat. The shaded end (about 14%) is kept free for the answer. JARVIS compacts on its own at the mark.');
    assert.equal(memView(ctx({ usableTokens: 128_000, modelLabel: null })).explain, 'Memory for this chat. JARVIS compacts on its own at the mark.');
  });
  it('keeps the bar visible for a tiny chat and empty for an empty one', () => {
    assert.equal(memView(ctx({ usedTokens: 300, ratio: 0.003 })).fill, 2);
    assert.equal(memView(ctx({ usedTokens: 0, ratio: 0 })).fill, 0);
    assert.equal(memView(ctx({ usedTokens: 300, ratio: 0.003 })).percentText, 'Under 1%');
    assert.equal(memView(ctx({ usedTokens: 0, ratio: 0 })).percentText, '0%');
  });
  it('never prints "48K of 32K": a chat past the whole memory is "too long" for that model', () => {
    const v = memView(ctx({ windowTokens: 32_000, usableTokens: 28_000, usedTokens: 48_000, ratio: 48 / 28, modelLabel: 'Fast' }));
    assert.deepEqual([v.over, v.percent, v.fill, v.level, v.words, v.short], [true, 100, 100, 'full', 'Too long for Fast (32K)', 'Over 32K']);
    assert.equal(v.sentence, 'JARVIS will compact before it answers.');
    assert.doesNotMatch(v.ariaLabel, /48K/);
    assert.equal(v.ariaLabel, 'Chat memory: too long for Fast (32K). Open details');
    assert.equal(memView(ctx({ windowTokens: 32_000, usedTokens: 48_000, modelLabel: null })).words, 'Too long for this model (32K)');
  });
  it('labels the button for a screen reader without the internal words', () => {
    const v = memView(ctx());
    assert.equal(v.ariaLabel, 'Chat memory: about 48K of 128K used. Open details');
    assert.doesNotMatch(JSON.stringify(v), /token|context window|ratio|handoff/i);
  });
  it('has a different sentence at each level, and they match the picture', () => {
    const s = (r: number) => memView(ctx({ ratio: r })).sentence;
    assert.equal(new Set([0.1, 0.65, 0.8, 0.97].map(s)).size, 4);
    assert.match(s(0.8), /next message/);
    assert.match(s(0.97), /before it answers/);
    assert.match(s(0.65), /Filling up/);
  });
});

describe('hasWindow', () => {
  it('treats a missing or zero window as unknown', () => {
    assert.deepEqual([hasWindow(ctx()), hasWindow(ctx({ windowTokens: 0 })), hasWindow(null), hasWindow({} as ChatContext)], [true, false, false, false]);
  });
});

describe('compactGate', () => {
  const idle = { answering: false, compacting: false };
  it('allows it when the server allows it and nothing is running', () => {
    assert.deepEqual(compactGate(ctx(), idle), { ok: true, reason: null });
  });
  it('explains why not, in plain words', () => {
    assert.equal(compactGate(ctx({ canHandOff: false, cannotHandOffReason: 'nothing_to_summarize' }), idle).reason, 'Nothing to summarize yet. Send a few messages first.');
    assert.equal(compactGate(ctx({ canHandOff: false }), idle).reason, 'Not available right now.');
    assert.equal(compactGate(ctx(), { answering: true, compacting: false }).reason, 'JARVIS is answering. Try again when it finishes.');
    assert.equal(compactGate(ctx(), { answering: false, compacting: true }).reason, 'Already compacting.');
    assert.equal(compactGate(ctx({ canHandOff: false }), { answering: true, compacting: true }).ok, false);
  });
});

describe('compactFailure', () => {
  it('maps the 409 codes', () => {
    const f = (code: string) => compactFailure(new ApiError(409, JSON.stringify({ error: 'conflict', code })));
    assert.deepEqual([f('busy').kind, f('busy').text, f('busy').retry], ['busy', 'JARVIS is still answering. Try again in a moment.', true]);
    assert.deepEqual([f('nothing_to_summarize').kind, f('nothing_to_summarize').retry], ['nothing_to_summarize', false]);
    assert.deepEqual([f('not_current').kind, f('not_current').retry], ['not_current', false]);
  });
  it('turns anything else into one calm sentence that says nothing changed', () => {
    for (const e of [new ApiError(500, 'internal'), new TypeError('Failed to fetch'), new ApiError(409, 'something else'), 'x', null]) {
      assert.deepEqual(compactFailure(e), { kind: 'failed', text: 'Could not compact this chat. Nothing was changed.', retry: true });
    }
  });
  it('does not read a code out of a non-409', () => {
    assert.equal(compactFailure(new ApiError(500, '{"code":"busy"}')).kind, 'failed');
  });
});

describe('the API error envelope', () => {
  const env = (code: string, details?: object) => new ApiError(409, JSON.stringify({ error: { code, message: 'm', ...(details ? { details } : {}) } }));
  it('reads the code and the head chat from { error: { code, details } }', () => {
    assert.deepEqual(conflictCode(env('not_current', { conversationId: 'head' })), { code: 'not_current', headId: 'head' });
    assert.equal(compactFailure(env('busy')).kind, 'busy');
    assert.equal(compactFailure(env('nothing_to_summarize')).kind, 'nothing_to_summarize');
  });
  it('knows a send that hit a busy chat, and nothing else', () => {
    assert.equal(isSendBusy(env('busy')), true);
    assert.deepEqual([isSendBusy(env('not_current')), isSendBusy(new ApiError(500, 'busy')), isSendBusy(new Error('busy'))], [false, false, false]);
  });
});

describe('compactedAnnouncement', () => {
  it('says the new, lower number', () => {
    assert.equal(compactedAnnouncement(ctx({ usedTokens: 6_000, ratio: 0.05 })), 'Chat compacted. Memory is now about 6K of 128K.');
    assert.equal(compactedAnnouncement(ctx({ usedTokens: 6_000, estimated: false })), 'Chat compacted. Memory is now 6K of 128K.');
    assert.equal(compactedAnnouncement(null), 'Chat compacted.');
  });
});
