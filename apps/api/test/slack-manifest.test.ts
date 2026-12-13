import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SLACK_REDIRECT_URI, SLACK_USER_SCOPES } from '@jarvis/tool-gateway';

const yml = readFileSync(new URL('../../../docs/integrations/slack-app-manifest.yml', import.meta.url), 'utf8');
const inApp = readFileSync(new URL('../../desktop/src/slack-manifest.ts', import.meta.url), 'utf8');

test('the manifest asks for exactly the scopes the code asks for, and registers the redirect address', () => {
  const scopes = [...yml.matchAll(/^\s+- ([a-z]+:[a-z]+)$/gm)].map((m) => m[1]!);
  assert.deepEqual([...scopes].sort(), [...SLACK_USER_SCOPES].sort());
  assert.ok(yml.includes(`- ${SLACK_REDIRECT_URI}`), 'the redirect URL is in the manifest');
  assert.match(yml, /^\s+user:$/m, 'user scopes, not bot scopes');
});

test('the copy shown in the app is the same manifest as the one in docs', () => {
  assert.ok(inApp.includes(yml.trimEnd()), 'the app\'s copy matches docs/integrations/slack-app-manifest.yml');
});
