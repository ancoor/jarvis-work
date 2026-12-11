import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SlackScanSettings } from '../src/slack-scan.ts';

const fresh = async () => new SlackScanSettings(await mkdtemp(join(tmpdir(), 'jscan-')));

test('filters start empty, are saved, trimmed, de-duplicated and sorted, and a field left out keeps its value', async () => {
  const s = await fresh();
  assert.deepEqual((await s.read()).filters, { skipChannels: [], vipSenders: [], quietDays: [] });
  await s.configure({ filters: { skipChannels: [' #random ', 'random', 'memes', ''], quietDays: [6, 0, 6] } });
  assert.deepEqual((await s.read()).filters, { skipChannels: ['#random', 'random', 'memes'], vipSenders: [], quietDays: [0, 6] });
  await s.configure({ filters: { vipSenders: ['Priya'] } });
  const f = (await s.read()).filters;
  assert.deepEqual([f.skipChannels.length, f.vipSenders, f.quietDays], [3, ['Priya'], [0, 6]]);
  await s.configure({ enabled: true });
  assert.deepEqual((await s.read()).filters.vipSenders, ['Priya'], 'other settings changes do not touch the filters');
});

test('bad filters are refused with a plain message and change nothing', async () => {
  const s = await fresh();
  await assert.rejects(s.configure({ filters: { quietDays: [7] } }), /days of the week/);
  await assert.rejects(s.configure({ filters: { quietDays: [1.5] } }), /days of the week/);
  await assert.rejects(s.configure({ filters: { skipChannels: ['x'.repeat(81)] } }), /at most 50 entries of up to 80/);
  await assert.rejects(s.configure({ filters: { vipSenders: Array.from({ length: 51 }, (_, i) => `p${i}`) } }), /at most 50/);
  await assert.rejects(s.configure({ filters: { skipChannels: 'random' as never } }), /must be a list/);
  assert.deepEqual((await s.read()).filters, { skipChannels: [], vipSenders: [], quietDays: [] });
});
