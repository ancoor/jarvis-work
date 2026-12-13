import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWorkType, pickWorkspace } from '../src/workspace.ts';

const list = [{ id: 'p', name: 'Personal', type: 'personal' }, { id: 'w', name: 'Acme', type: 'company' }];

test('the remembered workspace is used while it exists; otherwise the first; an empty list gives no workspace', () => {
  assert.equal(pickWorkspace(list, 'w'), 'w');
  assert.equal(pickWorkspace(list, 'deleted'), 'p');
  assert.equal(pickWorkspace(list, ''), 'p');
  assert.equal(pickWorkspace([], 'w'), '');
});

test('only a company workspace counts as Work', () => {
  assert.equal(isWorkType('company'), true);
  assert.equal(isWorkType('personal'), false);
  assert.equal(isWorkType('custom'), false);
  assert.equal(isWorkType(undefined), false);
});
