import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Api } from '../src/api.ts';

// Feature modules (src/features/*) add their endpoints to Api through `request`; the shared class keeps only the core ones.
test('Api offers the one request method features build on, next to the core endpoints', () => {
  const methods = Object.getOwnPropertyNames(Api.prototype).filter((n) => n !== 'constructor');
  assert.ok(methods.includes('request'));
  for (const core of ['tasks', 'brief', 'research', 'notifications', 'webSearchStatus']) assert.ok(methods.includes(core), core);
});
