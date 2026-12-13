import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatMessage } from '@jarvis/contracts';
import { fitHistory, messageTokens, windowFor } from '../src/context-fit.ts';

const msg = (role: 'user' | 'assistant', chars: number): ChatMessage => ({ role, content: 'x'.repeat(chars) });
const convo = (n: number, chars = 400): ChatMessage[] => Array.from({ length: n }, (_, i) => msg(i % 2 === 0 ? 'user' : 'assistant', chars));

test('the window follows the smallest model that could answer', () => {
  assert.equal(windowFor({ mode: 'local', online: true, hasCloudConnection: true }), 4096);
  assert.equal(windowFor({ mode: 'paid', online: true, hasCloudConnection: false }), 4096, 'only a local model is set up');
  assert.equal(windowFor({ mode: 'smart', online: false, hasCloudConnection: true }), 4096, 'offline Smart answers locally');
  assert.equal(windowFor({ mode: 'smart', online: true, hasCloudConnection: true }), 32_000);
  assert.equal(windowFor({ mode: 'free', online: true, hasCloudConnection: true }), 16_000);
  assert.equal(windowFor({ mode: 'paid', online: true, hasCloudConnection: true }), 32_000);
});

test('a short conversation is sent whole', () => {
  const c = convo(6);
  const f = fitHistory(c, 10_000);
  assert.deepEqual([f.messages.length, f.omitted], [6, 0]);
});

test('a long conversation keeps the newest messages that fit, starts on a user message, and says how many it left out', () => {
  const c = convo(40); // ~104 tokens each
  const f = fitHistory(c, 1000);
  assert.ok(f.messages.length < 40 && f.omitted === 40 - f.messages.length);
  assert.equal(f.messages.at(-1), c.at(-1), 'the newest message is last');
  assert.equal(f.messages[0]!.role, 'user');
  assert.ok(f.messages.reduce((n, m) => n + messageTokens(m), 0) <= 1000);
  assert.deepEqual(f.messages, c.slice(40 - f.messages.length), 'one unbroken recent stretch');
});

test('the newest message is kept even if it alone is over budget; pictures cost tokens', () => {
  const huge = [msg('user', 100), msg('assistant', 100), msg('user', 40_000)];
  const f = fitHistory(huge, 500);
  assert.deepEqual([f.messages.length, f.omitted], [1, 2]);
  const withImage: ChatMessage = { role: 'user', content: [{ type: 'text', text: 'what is this?' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }] };
  assert.ok(messageTokens(withImage) >= 800);
  assert.equal(fitHistory([msg('user', 40), msg('assistant', 40), withImage], 500).messages.length, 1);
});

test('an empty history is empty, and a leading assistant message is never sent first', () => {
  assert.deepEqual(fitHistory([], 100), { messages: [], omitted: 0 });
  const f = fitHistory([msg('assistant', 20), msg('user', 20)], 100_000);
  assert.deepEqual(f.messages.map((m) => m.role), ['user']);
  assert.equal(f.omitted, 1);
});
