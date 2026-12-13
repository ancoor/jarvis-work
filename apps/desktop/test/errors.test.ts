import assert from 'node:assert/strict';
import { test } from 'node:test';
import { friendlyError } from '../src/errors.ts';

test('the API error body becomes its message', () => {
  assert.equal(friendlyError('{"error":{"code":"unavailable","message":"Try again."}}'), 'Try again.');
  assert.equal(friendlyError('plain text'), 'plain text');
});
