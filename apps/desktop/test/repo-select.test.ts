import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DevRepoEntry } from '../src/api.ts';
import { ADD_ID, buildRows, moveActive, placePopover, scrollTopFor, subLong, subShort, triggerState } from '../src/repo-select.ts';

const shop: DevRepoEntry = { id: 'r1', name: 'shop-backend', path: 'D:\\Coding\\shop-backend', checks: [] };
const old: DevRepoEntry = { id: 'r2', name: 'shop-backend-old', path: 'D:\\Archive\\shop-backend-old\\', checks: [] };
const gh: DevRepoEntry = { id: 'r3', name: 'tools', path: 'D:\\Coding\\tools', checks: [], github: { owner: 'acme', repo: 'tools' } };

test('similar repositories are told apart by their folder, GitHub ones by owner/repo', () => {
  assert.equal(subShort(shop), 'shop-backend');
  assert.equal(subShort(old), 'shop-backend-old', 'a trailing slash does not hide the folder name');
  assert.equal(subLong(shop), 'D:\\Coding\\shop-backend');
  assert.equal(subLong(old), 'D:\\Archive\\shop-backend-old\\');
  assert.equal(subShort(gh), 'acme/tools');
  assert.equal(subLong(gh), 'acme/tools');
});

test('the branch work starts from is shown with the repository: first, then where it lives', () => {
  const withBranch: DevRepoEntry = { ...shop, sourceBranch: 'develop' };
  assert.equal(subShort(withBranch), 'develop · shop-backend');
  assert.equal(subLong(withBranch), 'develop · D:\\Coding\\shop-backend');
  assert.equal(subShort({ ...gh, sourceBranch: 'main' }), 'main · acme/tools');
  assert.equal(subLong(shop), 'D:\\Coding\\shop-backend', 'a repository added before branches existed shows as it did');
});

test('the list is None (only where it is a real choice), the repositories, and exactly one add row, last', () => {
  assert.deepEqual(buildRows([shop, gh], true).map((r) => r.kind), ['none', 'repo', 'repo', 'add']);
  assert.deepEqual(buildRows([shop, gh], false).map((r) => r.kind), ['repo', 'repo', 'add']);
  assert.deepEqual(buildRows([], true).map((r) => r.kind), ['none', 'add'], 'no dead "no repositories" row');
  assert.deepEqual(buildRows([], false).map((r) => r.kind), ['add']);
  const rows = buildRows([shop], true);
  assert.equal(rows.filter((r) => r.kind === 'add').length, 1);
  assert.equal(rows[rows.length - 1]!.id, ADD_ID);
  assert.equal(rows[0]!.id, '');
  assert.equal(rows[1]!.title, 'D:\\Coding\\shop-backend');
});

test('the closed field says what is chosen; with none to choose from and one required, the field itself is the add action', () => {
  assert.deepEqual(triggerState([], '', false), { kind: 'add' });
  assert.deepEqual(triggerState([], '', true), { kind: 'none', name: 'None (not code work)' });
  assert.deepEqual(triggerState([shop], 'r1', false), { kind: 'repo', name: 'shop-backend', sub: 'shop-backend', title: 'D:\\Coding\\shop-backend' });
  assert.deepEqual(triggerState([shop, gh], '', false), { kind: 'choose' });
  assert.deepEqual(triggerState([shop], '', true), { kind: 'none', name: 'None (not code work)' });
  assert.deepEqual(triggerState([shop], 'gone', true), { kind: 'none', name: 'None (not code work)' }, 'a removed repository falls back, never a blank field');
  assert.deepEqual(triggerState([shop], 'gone', false), { kind: 'choose' });
});

test('arrow keys move one row, stop at the ends, and Home/End jump', () => {
  assert.equal(moveActive(-1, 'ArrowDown', 4), 0);
  assert.equal(moveActive(-1, 'ArrowUp', 4), 3);
  assert.equal(moveActive(1, 'ArrowDown', 4), 2);
  assert.equal(moveActive(3, 'ArrowDown', 4), 3, 'no wrap past the last row');
  assert.equal(moveActive(0, 'ArrowUp', 4), 0, 'no wrap past the first row');
  assert.equal(moveActive(2, 'Home', 4), 0);
  assert.equal(moveActive(0, 'End', 4), 3);
  assert.equal(moveActive(0, 'ArrowDown', 0), -1);
});

test('the list opens below the field, flips above when there is no room below, and always stays inside the window', () => {
  const vp = { w: 1280, h: 900 };
  const mid = placePopover({ top: 300, bottom: 344, left: 400, width: 500 }, vp, 220);
  assert.deepEqual([mid.flip, mid.top, mid.left, mid.width, mid.maxHeight], [false, 348, 400, 500, 320]);
  const low = placePopover({ top: 820, bottom: 864, left: 400, width: 500 }, vp, 260);
  assert.equal(low.flip, true);
  assert.equal(low.bottom, 900 - 820 + 4);
  assert.equal(low.maxHeight, 320);
  const tight = placePopover({ top: 40, bottom: 84, left: 400, width: 500 }, { w: 1280, h: 200 }, 260);
  assert.equal(tight.flip, false, 'more room below than above, so it stays below');
  assert.ok(tight.maxHeight >= 120, 'never squashed to nothing; it scrolls inside');
  const narrow = placePopover({ top: 300, bottom: 344, left: 12, width: 366 }, { w: 390, h: 800 }, 200);
  assert.ok(narrow.left >= 8 && narrow.left + narrow.width <= 390 - 8, 'inside the window at phone width');
  const small = placePopover({ top: 300, bottom: 344, left: 100, width: 150 }, vp, 200);
  assert.equal(small.width, 280, 'never narrower than readable');
});

test('a list scrolls only itself: a row above is brought to the top, a row below to the bottom, one in view changes nothing', () => {
  const box = { scrollTop: 100, clientHeight: 200 };
  assert.equal(scrollTopFor(box, { offsetTop: 40, offsetHeight: 40 }), 40);
  assert.equal(scrollTopFor(box, { offsetTop: 320, offsetHeight: 40 }), 160);
  assert.equal(scrollTopFor(box, { offsetTop: 150, offsetHeight: 40 }), 100);
});
