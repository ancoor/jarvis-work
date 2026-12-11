import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STATE_TEXT, countdown, initials, repoChips, rollup, rowState, scopeText } from '../src/connection-state.ts';

const ok = { status: 'connected', enabled: true };
const needs = { status: 'needs_sign_in', enabled: true };

test('the header chip: nothing connected, connected, needs sign-in (counted and pluralised), waiting, paused', () => {
  assert.deepEqual(rollup([], false), { tone: 'neutral', label: 'Not connected', icon: 'plus' });
  assert.equal(rollup([ok, ok], false).label, 'Connected');
  assert.equal(rollup([ok, needs], false).label, 'Needs sign-in');
  assert.equal(rollup([needs, needs, ok], false).label, '2 need sign-in');
  assert.equal(rollup([needs], false).label, 'Needs sign-in');
  assert.equal(rollup([ok, { status: 'error', enabled: true }], false).tone, 'warning');
  assert.equal(rollup([ok, needs], true).label, 'Waiting for GitHub');
  assert.equal(rollup([{ status: 'connected', enabled: false }], false).label, 'Paused');
  assert.equal(rollup([ok, { status: 'connected', enabled: false }], false).label, 'Connected', 'one paused account does not pause the card');
});

test('a failed sign-in is shown on its row, never as a header state', () => {
  assert.ok(!/fail/i.test(rollup([needs], false).label));
});

test('an account row: waiting and failed win over what is stored; a switched-off signed-in account is paused', () => {
  assert.equal(rowState(ok, { waiting: false, failed: false }), 'signed-in');
  assert.equal(rowState({ status: 'connected', enabled: false }, { waiting: false, failed: false }), 'paused');
  assert.equal(rowState(needs, { waiting: false, failed: false }), 'needs-sign-in');
  assert.equal(rowState({ status: 'error', enabled: true }, { waiting: false, failed: false }), 'needs-attention');
  assert.equal(rowState(ok, { waiting: true, failed: true }), 'waiting');
  assert.equal(rowState(needs, { waiting: false, failed: true }), 'failed');
  for (const s of ['signed-in', 'paused', 'needs-sign-in', 'needs-attention', 'waiting', 'failed'] as const) assert.ok(STATE_TEXT[s]);
});

test('avatar initials from a handle or a label', () => {
  assert.equal(initials('@ancoor-dev'), 'AD');
  assert.equal(initials('Home GitHub'), 'HG');
  assert.equal(initials('octocat'), 'OC');
  assert.equal(initials('x'), 'X');
  assert.equal(initials('  '), '?');
});

test('the countdown reads minutes and seconds and never goes negative', () => {
  assert.equal(countdown(161_000), '2:41');
  assert.equal(countdown(180_000), '3:00');
  assert.equal(countdown(59_100), '1:00');
  assert.equal(countdown(-5), '0:00');
});

test('repository chips: up to three, then how many more', () => {
  assert.deepEqual(repoChips(['a']), { shown: ['a'], more: 0 });
  assert.deepEqual(repoChips(['a', 'b', 'c', 'd', 'e']), { shown: ['a', 'b', 'c'], more: 2 });
  assert.deepEqual(repoChips([]), { shown: [], more: 0 });
});

test('where an account applies, in plain words', () => {
  const name = (id: string) => ({ w1: 'Personal', w2: 'Work' } as Record<string, string>)[id] ?? id;
  assert.equal(scopeText({ kind: 'work', workspaceIds: ['w2'] }, name), 'Only in Work');
  assert.equal(scopeText({ kind: 'work' }, name), 'Company workspaces');
  assert.equal(scopeText({ kind: 'personal', workspaceIds: [] }, name), 'Personal and other workspaces');
});
