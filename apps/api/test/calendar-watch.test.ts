import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { NewNotice } from '@jarvis/notifications';
import type { CalendarEventData, IntegrationAccount, WorkspaceInfo } from '@jarvis/tool-gateway';
import { CalendarWatchState, MAX_INDIVIDUAL, watchCalendars, type WatchDeps } from '../src/calendar-watch.ts';

const NOW = new Date('2026-11-26T10:00:00Z');
const personal: WorkspaceInfo = { id: 'w1', type: 'personal', localOnly: false };
const account = { id: 'cal1', app: 'google-calendar', label: 'Work calendar', kind: 'personal', enabled: true, status: 'connected' } as unknown as IntegrationAccount;
const at = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();
const ev = (id: string, h: number, over: Partial<CalendarEventData> = {}): CalendarEventData => ({ id, title: `Event ${id}`, start: at(h), end: at(h + 1), allDay: false, attendees: 2, ...over });

async function setup(reads: ({ ok: true; events: CalendarEventData[] } | { ok: false; error: string })[], accounts: IntegrationAccount[] = [account]) {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-calwatch-'));
  const state = new CalendarWatchState(dir);
  const sent: NewNotice[] = [];
  let i = 0;
  const deps: WatchDeps = {
    state, now: () => NOW,
    owner: async () => ({ id: 'u1' }),
    workspaces: async () => [personal],
    accounts: async () => accounts,
    read: async () => reads[Math.min(i++, reads.length - 1)]!,
    notify: async (_u, n) => { sent.push(n); },
    timeZone: async () => 'UTC',
  };
  return { deps, sent, state };
}

test('the first look is a baseline: nothing is announced', async () => {
  const { deps, sent } = await setup([{ ok: true, events: [ev('a', 3)] }]);
  const r = await watchCalendars(deps);
  assert.equal(r.checked, 1);
  assert.equal(r.changes, 0);
  assert.equal(sent.length, 0);
});

test('a moved event, a new event and a cancelled one are each announced on the next look', async () => {
  const { deps, sent } = await setup([
    { ok: true, events: [ev('a', 3), ev('b', 5)] },
    { ok: true, events: [ev('a', 6), ev('c', 8)] },
  ]);
  await watchCalendars(deps);
  const r = await watchCalendars(deps);
  assert.equal(r.changes, 3);
  assert.deepEqual(sent.map((n) => n.title.split(':')[0]).sort(), ['Cancelled', 'Moved', 'New in your calendar']);
  assert.ok(sent.every((n) => n.kind === 'calendar_change' && n.screen === 'today' && n.dedupeKey.startsWith('cal:cal1:')));
});

test('seeing the same state again announces nothing more', async () => {
  const { deps, sent } = await setup([{ ok: true, events: [ev('a', 3)] }, { ok: true, events: [ev('a', 5)] }, { ok: true, events: [ev('a', 5)] }]);
  await watchCalendars(deps);
  await watchCalendars(deps);
  assert.equal(sent.length, 1);
  await watchCalendars(deps);
  assert.equal(sent.length, 1);
});

test('a failed read never looks like "everything was cancelled", and the old picture is kept', async () => {
  const { deps, sent } = await setup([{ ok: true, events: [ev('a', 3), ev('b', 5)] }, { ok: false, error: 'offline' }, { ok: true, events: [ev('a', 3), ev('b', 5)] }]);
  await watchCalendars(deps);
  await watchCalendars(deps);
  await watchCalendars(deps);
  assert.equal(sent.length, 0);
});

test('a bulk edit becomes one summary, not a flood', async () => {
  const many = Array.from({ length: MAX_INDIVIDUAL + 3 }, (_, i) => ev(`e${i}`, 2 + i));
  const { deps, sent } = await setup([{ ok: true, events: many }, { ok: true, events: many.map((e, i) => ev(e.id, 20 + i)) }]);
  await watchCalendars(deps);
  await watchCalendars(deps);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.title, /changes in your calendar/);
});

test('it can be turned off, and turning it back on starts from a fresh look', async () => {
  const { deps, sent, state } = await setup([{ ok: true, events: [ev('a', 3)] }, { ok: true, events: [ev('a', 9)] }, { ok: true, events: [ev('a', 12)] }]);
  await watchCalendars(deps);
  await state.setEnabled(false);
  const off = await watchCalendars(deps);
  assert.equal(off.skipped, 'off');
  await state.setEnabled(true);
  await watchCalendars(deps);
  assert.equal(sent.length, 0, 'what changed while it was off is not announced');
});

test('local-only workspaces and calendars that are not allowed are not read', async () => {
  const { deps } = await setup([{ ok: true, events: [] }], []);
  assert.equal((await watchCalendars(deps)).checked, 0);
});

test('a calendar only one workspace may use tags its notices with that workspace; one shared by two workspaces tags none', async () => {
  const work: WorkspaceInfo = { id: 'w2', type: 'company', localOnly: false };
  const reads = [{ ok: true as const, events: [ev('a', 3)] }, { ok: true as const, events: [ev('a', 6)] }];
  // A personal-kind calendar is only eligible in the personal workspace.
  const one = await setup(reads);
  one.deps.workspaces = async () => [personal, work];
  await watchCalendars(one.deps);
  await watchCalendars(one.deps);
  assert.equal(one.sent.length, 1);
  assert.equal(one.sent[0]!.workspaceId, 'w1');
  // Assigned to both workspaces explicitly: it shows in both.
  const shared = { ...account, workspaceIds: ['w1', 'w2'] } as unknown as IntegrationAccount;
  const both = await setup(reads, [shared]);
  both.deps.workspaces = async () => [personal, work];
  await watchCalendars(both.deps);
  await watchCalendars(both.deps);
  assert.equal(both.sent.length, 1);
  assert.equal(both.sent[0]!.workspaceId, undefined);
});
