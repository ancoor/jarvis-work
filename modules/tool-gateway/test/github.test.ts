import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPullRequest, gitAuthEnv, listGithubRepos, parseGithubRemote, pollDeviceFlow, startDeviceFlow, verifyGithubToken } from '../src/github.ts';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test('the device flow gives a short code to type on github.com, then waits, slows down, and finally returns a token', async () => {
  const seen: string[] = [];
  const f = (async (url: string, init?: RequestInit) => { seen.push(`${url} ${init?.body}`); return reply(200, { device_code: 'DC', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 }); }) as unknown as typeof fetch;
  const d = await startDeviceFlow('Iv1.client', f);
  assert.deepEqual([d.userCode, d.verificationUri, d.interval], ['ABCD-1234', 'https://github.com/login/device', 5]);
  assert.match(seen[0]!, /client_id=Iv1.client/);
  assert.match(seen[0]!, /scope=repo/);
  const answers = [{ error: 'authorization_pending' }, { error: 'slow_down' }, { access_token: 'gho_secret', scope: 'repo' }];
  const p = (async () => reply(200, answers.shift())) as unknown as typeof fetch;
  assert.deepEqual(await pollDeviceFlow('c', 'DC', p), { kind: 'pending' });
  assert.deepEqual(await pollDeviceFlow('c', 'DC', p), { kind: 'slow_down' });
  assert.deepEqual(await pollDeviceFlow('c', 'DC', p), { kind: 'token', token: 'gho_secret', scopes: ['repo'] });
  for (const [error, kind] of [['access_denied', 'denied'], ['expired_token', 'expired']] as const) assert.deepEqual(await pollDeviceFlow('c', 'DC', (async () => reply(200, { error })) as unknown as typeof fetch), { kind });
  await assert.rejects(pollDeviceFlow('c', 'DC', (async () => reply(200, { error: 'weird' })) as unknown as typeof fetch), /weird/);
});

test('start errors are explained: device flow switched off, wrong client id', async () => {
  const off = (async () => reply(200, { error: 'device_flow_disabled' })) as unknown as typeof fetch;
  await assert.rejects(startDeviceFlow('c', off), /Enable Device Flow/);
  const wrong = (async () => reply(200, { error: 'incorrect_client_credentials' })) as unknown as typeof fetch;
  await assert.rejects(startDeviceFlow('c', wrong), /does not recognise that Client ID/);
});

test('listing repositories keeps only ones the owner can push to, newest push first, and pages until a short page', async () => {
  const pages: unknown[][] = [
    Array.from({ length: 100 }, (_, i) => ({ full_name: `o/r${i}`, private: i % 2 === 0, default_branch: 'main', clone_url: `https://github.com/o/r${i}.git`, description: null, pushed_at: '2026-11-01', permissions: { push: i !== 3 } })),
    [{ full_name: 'o/last', private: false, default_branch: 'dev', clone_url: 'https://github.com/o/last.git', description: 'x', pushed_at: '2026-10-01' }],
  ];
  const urls: string[] = [];
  const f = (async (url: string, init?: RequestInit) => { urls.push(url); assert.equal((init?.headers as Record<string, string>)['authorization'], 'Bearer tok'); return reply(200, pages.shift() ?? []); }) as unknown as typeof fetch;
  const repos = await listGithubRepos('tok', f);
  assert.equal(repos.length, 100, '99 pushable on page one plus the last');
  assert.ok(!repos.some((r) => r.fullName === 'o/r3'), 'read-only repository left out');
  assert.equal(repos.at(-1)!.defaultBranch, 'dev');
  assert.equal(urls.length, 2);
  await assert.rejects(listGithubRepos('bad', (async () => reply(401, { message: 'Bad credentials' })) as unknown as typeof fetch), /Connect again/);
});

test('remote urls of every common shape give owner and repo; other hosts and junk give nothing', () => {
  for (const u of ['https://github.com/acme/shop.git', 'https://github.com/acme/shop', 'git@github.com:acme/shop.git', 'ssh://git@github.com/acme/shop.git', 'https://user@github.com/acme/shop.git', 'https://github.com/acme/shop/']) assert.deepEqual(parseGithubRemote(u), { owner: 'acme', repo: 'shop' }, u);
  for (const u of ['https://gitlab.com/acme/shop.git', 'not a url', 'https://github.com/acme', '']) assert.equal(parseGithubRemote(u), undefined, u);
});

test('git gets the token through the environment, never a command line', () => {
  const env = gitAuthEnv('gho_secret');
  assert.equal(env['GIT_CONFIG_KEY_0'], 'http.https://github.com/.extraheader');
  assert.equal(Buffer.from(env['GIT_CONFIG_VALUE_0']!.replace('AUTHORIZATION: basic ', ''), 'base64').toString(), 'x-access-token:gho_secret');
  assert.equal(env['GIT_TERMINAL_PROMPT'], '0');
});

test('opening a pull request returns its address; a duplicate and a permission problem are explained without the token', async () => {
  const ok = (async (_u: string, init?: RequestInit) => { assert.match(String(init?.body), /"head":"jarvis\/x-1"/); return reply(201, { html_url: 'https://github.com/o/r/pull/9', number: 9 }); }) as unknown as typeof fetch;
  assert.deepEqual(await createPullRequest('tok', { owner: 'o', repo: 'r', head: 'jarvis/x-1', base: 'main', title: 't', body: 'b' }, ok), { url: 'https://github.com/o/r/pull/9', number: 9 });
  const dup = (async () => reply(422, { message: 'Validation Failed', errors: [{ message: 'A pull request already exists for o:jarvis/x-1.' }] })) as unknown as typeof fetch;
  await assert.rejects(createPullRequest('tok', { owner: 'o', repo: 'r', head: 'h', base: 'main', title: 't', body: 'b' }, dup), /already exists/);
  const nope = (async () => reply(404, { message: 'Not Found' })) as unknown as typeof fetch;
  await assert.rejects(createPullRequest('tok', { owner: 'o', repo: 'r', head: 'h', base: 'main', title: 't', body: 'b' }, nope), (e: Error) => /can push to o\/r/.test(e.message) && !e.message.includes('tok'));
  assert.deepEqual(await verifyGithubToken('tok', (async () => reply(200, { login: 'sam' })) as unknown as typeof fetch), { login: 'sam' });
  await assert.rejects(verifyGithubToken('tok', (async () => reply(401, {})) as unknown as typeof fetch), /Connect again/);
});
