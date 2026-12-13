import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstFailure, revealDelay, rowLabel, rowValue, rowViews } from '../src/firstrun/check.ts';
import { checkFail } from '../src/firstrun/copy.ts';
import type { CheckRow } from '../src/firstrun/types.ts';

const row = (id: CheckRow['id'], value: string, failKind: CheckRow['failKind'] = null): CheckRow => ({ id, label: 'x', value, state: failKind ? 'failed' : 'ok', failKind });

test('row values are plain words made from the shell value', () => {
  assert.equal(rowValue(row('os', 'Windows (build 26100)')), 'Windows 11');
  assert.equal(rowValue(row('os', 'Windows (build 19045)')), 'Windows 10');
  assert.equal(rowValue(row('os', 'Windows (build 17763)', 'osTooOld')), 'Windows 10 (too old)');
  assert.equal(rowValue(row('disk', '48.0 GB free')), '48.0 GB free');
  assert.equal(rowValue(row('dataFolder', 'writable')), 'Can save files');
  assert.equal(rowValue(row('dataFolder', 'access denied', 'dataFolderBlocked')), 'Blocked');
  assert.equal(rowValue(row('virtualization', 'on')), 'Turned on');
  assert.equal(rowValue(row('virtualization', 'off', 'virtualizationOff')), 'Turned off');
  assert.equal(rowValue(row('virtualization', 'not detected')), 'Not detected');
  assert.equal(rowValue(row('port', '5433 free')), 'Free');
  assert.equal(rowValue(row('port', '5433 in use by JARVIS')), 'Ready');
  assert.equal(rowValue(row('port', '5433 in use by another program', 'portBusy')), 'In use');
});

test('the first row is named for the platform', () => {
  assert.equal(rowLabel(row('os', 'macOS 14')), 'macOS');
  assert.equal(rowLabel(row('os', 'Windows (build 26100)')), 'Windows');
  assert.equal(rowLabel(row('disk', '1 GB free')), 'Free space');
});

test('when several rows fail, the one no retry fixes is explained first', () => {
  const rows = [row('port', 'busy', 'portBusy'), row('disk', '1.2 GB free', 'diskLow'), row('os', 'old', 'osTooOld')];
  assert.equal(firstFailure(rows)?.kind, 'osTooOld');
  assert.equal(firstFailure([row('os', 'ok')]), null);
});

test('rows resolve in order: resolved, one running, the rest waiting', () => {
  const rows = [row('os', 'a'), row('disk', 'b', 'diskLow'), row('dataFolder', 'c')];
  assert.deepEqual(rowViews(rows, 0), ['running', 'waiting', 'waiting']);
  assert.deepEqual(rowViews(rows, 2), ['ok', 'failed', 'running']);
  assert.deepEqual(rowViews(rows, 3), ['ok', 'failed', 'ok']);
  assert.deepEqual(rowViews(null, 0), ['running', 'waiting', 'waiting', 'waiting', 'waiting']);
});

test('results that arrive together are staggered 120 ms apart; one alone is not delayed', () => {
  assert.deepEqual([0, 1, 2].map((i) => revealDelay(i, 5)), [0, 120, 240]);
  assert.equal(revealDelay(0, 1), 0);
});

test('the disk message names what was found, and a missing value still reads well', () => {
  assert.match(checkFail('diskLow', { value: '1.2 GB free' }).cause, /about 4 GB and found 1\.2 GB/);
  assert.doesNotMatch(checkFail('diskLow', {}).cause, /found/);
  assert.match(checkFail('dataFolderBlocked', { value: 'C:\\data' }).cause, /C:\\data/);
});
