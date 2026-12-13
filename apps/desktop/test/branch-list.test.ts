import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SEARCH_LIMIT, branchRows } from '../src/branch-list.ts';

const all = ['main', 'development', 'infra-cleanup', 'feature/a', 'feature/b', 'mia/login', 'release/1.0'];

test('without a search: the default, then the branch chosen now, then the owner\'s own; everything else is counted, not listed', () => {
  const r = branchRows(all, { value: 'main', defaultBranch: 'main', mine: ['mia/login', 'feature/a'], query: '' });
  assert.deepEqual(r.rows.map((x) => x.name), ['main', 'mia/login', 'feature/a']);
  assert.deepEqual(r.rows[0]!.tags, ['default']);
  assert.deepEqual(r.rows[1]!.tags, ['yours']);
  assert.equal(r.hidden, 4);
});

test('a chosen branch that is neither default nor the owner\'s stays visible so the list never hides what is selected', () => {
  const r = branchRows(all, { value: 'infra-cleanup', defaultBranch: 'main', mine: [], query: '  ' });
  assert.deepEqual(r.rows.map((x) => x.name), ['main', 'infra-cleanup']);
  assert.equal(r.hidden, 5);
});

test('with the owner\'s branches not known yet (or none) only the default is offered; unknown names are ignored', () => {
  assert.deepEqual(branchRows(all, { value: 'main', defaultBranch: 'main', query: '' }).rows.map((x) => x.name), ['main']);
  assert.deepEqual(branchRows(all, { value: '', defaultBranch: 'gone', mine: ['nope'], query: '' }).rows, []);
});

test('a search looks through every branch, case-insensitively, names starting with it first, then the owner\'s', () => {
  const r = branchRows(all, { value: 'main', defaultBranch: 'main', mine: ['mia/login'], query: 'IN' });
  assert.deepEqual(r.rows.map((x) => x.name), ['infra-cleanup', 'mia/login', 'main']);
  assert.equal(r.hidden, 0);
  assert.deepEqual(branchRows(all, { value: '', query: 'feature/' }).rows.map((x) => x.name), ['feature/a', 'feature/b']);
  assert.deepEqual(branchRows(all, { value: '', query: 'zzz' }).rows, []);
});

test('a search shows at most 50 and says how many more matched', () => {
  const many = Array.from({ length: 120 }, (_, i) => `feature/${i}`);
  const r = branchRows(many, { value: '', query: 'feature' });
  assert.equal(r.rows.length, SEARCH_LIMIT);
  assert.equal(r.cut, 70);
});
