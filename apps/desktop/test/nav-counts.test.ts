import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countText, navAriaLabel, shortCount, showCount } from '../src/nav-counts.ts';

test('counts read as numbers up to 99 and as 99+ beyond, so a pill never outgrows its tile', () => {
  assert.deepEqual([1, 9, 24, 99, 100, 120, 5000].map(countText), ['1', '9', '24', '99', '99+', '99+', '99+']);
});

test('zero, negative and invalid counts are never drawn', () => {
  assert.deepEqual([0, -3, Number.NaN, Number.POSITIVE_INFINITY, 0.4].map(showCount), [false, false, false, false, false]);
  assert.deepEqual([1, 24, 120, 0.6].map(showCount), [true, true, true, true]);
});

test('the accessible name says what each number counts, in one sentence, and leaves out what is zero', () => {
  assert.equal(navAriaLabel('Today', ['3 meetings left today', '3 approved tasks open']), 'Today, 3 meetings left today, 3 approved tasks open');
  assert.equal(navAriaLabel('Approvals', [], 2), 'Approvals, 2 waiting');
  assert.equal(navAriaLabel('Tasks', ['6 drafts waiting for your decision']), 'Tasks, 6 drafts waiting for your decision');
  assert.equal(navAriaLabel('Backup', [], 0), 'Backup');
});

test('the short form for a tight tile is 1 to 9 and then 9+, so a capsule fits the icon rail', () => {
  assert.deepEqual([1, 5, 9, 10, 24, 120].map(shortCount), ['1', '5', '9', '9+', '9+', '9+']);
});
