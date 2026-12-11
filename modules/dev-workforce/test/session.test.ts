import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_LIMITS, afterCompaction, buildDeveloperArgs, buildCompactArgs, buildHandoffNote, newSession, nextAction, parseDeveloperOutput, plainStatus, tokensText } from '../src/index.ts';

const L = DEFAULT_LIMITS;

test('a session is left alone until it is big, compacted when big, and handed over when very big; a fresh one is never touched', () => {
  assert.equal(nextAction({ fresh: true, contextTokens: 500_000 }, L), 'none');
  assert.equal(nextAction({ fresh: false, contextTokens: 40_000 }, L), 'none');
  assert.equal(nextAction({ fresh: false, contextTokens: L.compactAt }, L), 'compact');
  assert.equal(nextAction({ fresh: false, contextTokens: L.handoffAt - 1 }, L), 'compact');
  assert.equal(nextAction({ fresh: false, contextTokens: L.handoffAt }, L), 'handoff');
});

test('after a compaction the size is estimated with the fixed baseline added; still too big means hand over', () => {
  assert.deepEqual(afterCompaction(14_215, L), { contextTokens: 14_215 + L.baseline, action: 'keep' });
  assert.equal(afterCompaction(80_000, L).action, 'handoff');
  const unknown = afterCompaction(undefined, L);
  assert.equal(unknown.action, 'keep');
  assert.ok(unknown.contextTokens < L.compactAt, 'an unreported result does not trigger compaction again straight away');
});

test('a new session after a handoff remembers the old ones and counts handoffs; the first session has no history', () => {
  const now = new Date('2026-11-23T10:00:00Z');
  const a = newSession('A', now, L);
  assert.deepEqual([a.id, a.fresh, a.history, a.handoffs], ['A', true, [], 0]);
  const b = newSession('B', new Date('2026-11-23T11:00:00Z'), L, { ...a, fresh: false, compactions: 2 }, 'handoff', 'note');
  assert.deepEqual([b.id, b.handoffs, b.compactions, b.handoffNote, b.history.map((h) => [h.id, h.endedBecause])], ['B', 1, 2, 'note', [['A', 'handoff']]]);
  const c = newSession('C', now, L, b, 'lost');
  assert.deepEqual(c.history.map((h) => [h.id, h.endedBecause]), [['A', 'handoff'], ['B', 'lost']]);
});

test("the handoff note carries the goal, the recent conversation (not JARVIS's own notes), changed files, failing checks and any open question", () => {
  const note = buildHandoffNote({
    title: 'Fix rounding', instructions: 'Round invoice totals half-up and add a test.',
    result: {
      chat: [{ role: 'owner', text: 'Fix the rounding' }, { role: 'agent', text: 'Changed totals.ts' }, { role: 'system', text: "Compacted this task's memory" }, { role: 'owner', text: 'Also cover EU invoices' }],
      changedFiles: ['src/totals.ts', 'test/totals.test.ts'], diffStat: ' 2 files changed',
      checks: [{ command: 'pnpm test', passed: false, tail: 'expected 10.01 got 10.00' }, { command: 'pnpm typecheck', passed: true, tail: '' }],
      reasons: ['pnpm test failed (exit 1).'], question: "Half-up or banker's?",
    },
  });
  for (const part of ['HANDOFF', 'Task: Fix rounding', 'Round invoice totals half-up', 'Owner: Fix the rounding', 'You: Changed totals.ts', 'Owner: Also cover EU invoices', 'src/totals.ts, test/totals.test.ts', 'pnpm test failed', 'expected 10.01 got 10.00', "You had asked the owner: Half-up or banker's?"]) assert.ok(note.includes(part), part);
  assert.ok(!note.includes('Compacted this task'), 'system notes are not repeated');
  assert.ok(!note.includes('pnpm typecheck failed'), 'passing checks are not listed as failing');
  assert.ok(buildHandoffNote({ title: 't', instructions: 'x'.repeat(20_000), result: {} }).length <= 7001, 'bounded');
});

test('status in plain words: in progress (with the stage), waiting for you, done, needs attention, stopped', () => {
  const t = (status: string, phase = 'done', question?: string) => plainStatus({ status, phase, result: question ? { question } : {} });
  assert.deepEqual(t('working', 'agent'), { state: 'in_progress', text: 'in progress: Claude is working on it' });
  assert.match(t('working', 'compacting').text, /compacting its memory/);
  assert.match(t('working', 'handoff').text, /handing over to a fresh Claude session/);
  assert.match(t('working', 'checks').text, /running the checks/);
  assert.deepEqual(t('needs_input', 'done', 'Which DB?'), { state: 'waiting_for_you', text: 'waiting for you: Which DB?' });
  assert.equal(t('ready').state, 'done');
  assert.match(t('ready').text, /done and verified/);
  assert.equal(t('pr_opened').state, 'done');
  assert.equal(t('needs_work').state, 'needs_attention');
  for (const s of ['failed', 'cancelled', 'discarded']) assert.equal(t(s).state, 'stopped', s);
});

test('the run uses its own session: a new one is created by id, a later one is resumed, and nothing is saved when there is no session', () => {
  const first = buildDeveloperArgs('sonnet', { id: 'S1', resume: false });
  assert.ok(first.join(' ').includes('--session-id S1') && !first.includes('--no-session-persistence') && !first.includes('--resume'));
  const later = buildDeveloperArgs('sonnet', { id: 'S1', resume: true });
  assert.ok(later.join(' ').includes('--resume S1') && !later.includes('--session-id'));
  assert.ok(buildDeveloperArgs('sonnet').includes('--no-session-persistence'));
  const c = buildCompactArgs('sonnet', 'S1');
  assert.ok(c.join(' ').includes('--resume S1') && !c.includes('--disable-slash-commands') && !c.includes('--allowedTools'), 'the slash command must stay enabled and no tools are offered');
});

test("the output of a run gives the session id, the context size at the last turn, and a compaction's before and after", () => {
  const out = [
    '{"type":"system","subtype":"init","session_id":"S1"}',
    '{"type":"assistant","message":{"usage":{"input_tokens":2,"cache_creation_input_tokens":12000,"cache_read_input_tokens":14000,"output_tokens":20}}}',
    '{"type":"assistant","message":{"usage":{"input_tokens":2,"cache_creation_input_tokens":183,"cache_read_input_tokens":27086,"output_tokens":1}}}',
    '{"type":"system","subtype":"compact_boundary","session_id":"S1","compact_metadata":{"trigger":"manual","pre_tokens":67492,"post_tokens":14215}}',
    '{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"S1"}',
  ].join('\n');
  const p = parseDeveloperOutput(out);
  assert.deepEqual([p.sessionId, p.contextTokens, p.compact], ['S1', 27271, { ok: true, preTokens: 67492, postTokens: 14215 }]);
  assert.equal(parseDeveloperOutput('noise').contextTokens, undefined);
  assert.equal(tokensText(450), '450');
  assert.equal(tokensText(45_300), '45k');
  assert.equal(tokensText(1_250_000), '1.3M');
});
