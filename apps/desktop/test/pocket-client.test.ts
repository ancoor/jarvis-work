import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorText, httpPocketClient } from '../src/pocket-client.ts';

type Call = { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } | undefined };
const fake = (replies: { ok?: boolean; status?: number; body?: string }[]) => {
  const calls: Call[] = [];
  let i = 0;
  const f = async (url: string, init?: Call['init']) => { calls.push({ url, init }); const r = replies[Math.min(i++, replies.length - 1)]!; return { ok: r.ok ?? true, status: r.status ?? 200, text: async () => r.body ?? '' }; };
  return { f, calls };
};

test('every call carries the bearer token and goes to the pocket endpoints', async () => {
  const { f, calls } = fake([{ body: JSON.stringify({ state: 'not_installed' }) }, { status: 204 }, { status: 204 }, { status: 204 }, { body: '{"freed_mb":1300}' }]);
  const c = httpPocketClient('http://127.0.0.1:9', 'tok', f);
  assert.equal((await c.status())?.state, 'not_installed');
  await c.install();
  await c.download('english', 'eve');
  await c.cancel();
  assert.deepEqual(await c.remove(), { freedMb: 1300 });
  assert.deepEqual(calls.map((x) => `${x.init?.method} ${x.url}`), [
    'GET http://127.0.0.1:9/voice/pocket/status', 'POST http://127.0.0.1:9/voice/pocket/install', 'POST http://127.0.0.1:9/voice/pocket/download', 'POST http://127.0.0.1:9/voice/pocket/cancel', 'POST http://127.0.0.1:9/voice/pocket/remove',
  ]);
  assert.ok(calls.every((x) => x.init?.headers?.['Authorization'] === 'Bearer tok'));
  assert.equal(calls[2]!.init?.body, JSON.stringify({ model: 'english', voice: 'eve' }));
});

test('an empty 204 reply is success, and a remove with no body frees nothing known', async () => {
  const { f } = fake([{ status: 204 }]);
  const c = httpPocketClient('http://x', 't', f);
  await c.install();
  assert.deepEqual(await c.remove(), { freedMb: undefined });
  assert.equal(await c.status(), null);
});

test('a failed call throws the server message in words, never JSON', async () => {
  const { f } = fake([{ ok: false, status: 409, body: '{"detail":"Another task is running."}' }, { ok: false, status: 500, body: '{"x":1}' }, { ok: false, status: 401, body: '' }]);
  const c = httpPocketClient('http://x', 't', f);
  await assert.rejects(c.install(), /Another task is running\./);
  await assert.rejects(c.install(), (e: Error) => !/[{}]/.test(e.message) && /Try again/.test(e.message));
  await assert.rejects(c.install(), /not allowed/);
  assert.equal(errorText(500, 'Disk is full'), 'Disk is full');
});
