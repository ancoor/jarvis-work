import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Exec } from '@jarvis/dev-workforce';
import { githubTokenViaGit, pickAccount, tokenFromFill } from '../src/github-browser.ts';

const SECRET = 'gho_SuperSecretToken123';

interface Call { args: string[]; input?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }
function fake(o: { lists?: (string | undefined)[]; login?: { code: number; timedOut?: boolean }; fill?: string } = {}) {
  const calls: Call[] = [];
  const lists = [...(o.lists ?? ['alice\n', 'alice\nbob\n'])];
  const run: Exec = async (_cmd, args, opts) => {
    calls.push({ args, ...(opts?.input !== undefined ? { input: opts.input } : {}), ...(opts?.env ? { env: opts.env } : {}), ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) });
    if (args[2] === 'list') { const next = lists.length > 1 ? lists.shift() : lists[0]; return next === undefined ? { code: 1, stdout: '', stderr: 'not a git command', timedOut: false } : { code: 0, stdout: next, stderr: '', timedOut: false }; }
    if (args[2] === 'login') return { code: o.login?.code ?? 0, stdout: '', stderr: '', timedOut: o.login?.timedOut ?? false };
    if (args[0] === 'credential' && args[1] === 'fill') return { code: 0, stdout: o.fill ?? `protocol=https\nhost=github.com\nusername=bob\npassword=${SECRET}\n`, stderr: '', timedOut: false };
    return { code: 0, stdout: '', stderr: '', timedOut: false };
  };
  return { run, calls };
}

describe('which account the sign-in produced', () => {
  it('a new account first, else one not already connected, else the first', () => {
    assert.equal(pickAccount(['alice'], ['alice', 'bob'], ['alice']), 'bob');
    assert.equal(pickAccount(['alice', 'bob'], ['alice', 'bob'], ['alice']), 'bob', 're-signed in: the one JARVIS does not have yet');
    assert.equal(pickAccount(['alice'], ['alice'], ['alice']), 'alice');
    assert.equal(pickAccount([], [], []), undefined);
    assert.equal(pickAccount(['Alice'], ['alice', 'BOB'], ['ALICE']), 'BOB', 'names compare without case');
  });
  it('reads the password line of what the credential helper printed', () => {
    assert.equal(tokenFromFill(`protocol=https\nhost=github.com\nusername=x\npassword=${SECRET}\n`), SECRET);
    assert.equal(tokenFromFill('protocol=https\nhost=github.com\n'), '');
  });
});

describe('connecting GitHub through the browser', () => {
  it('adds an account in the browser, then reads that account\'s token once, quietly', async () => {
    const s = fake();
    const r = await githubTokenViaGit({ run: s.run, connected: ['alice'] });
    assert.deepEqual(r, { ok: true, username: 'bob', token: SECRET });
    const login = s.calls.find((c) => c.args[2] === 'login')!;
    assert.deepEqual(login.args, ['credential-manager', 'github', 'login', '--browser']);
    assert.equal(login.env?.GCM_INTERACTIVE, 'auto');
    assert.ok((login.timeoutMs ?? 0) >= 120_000);
    const fill = s.calls.find((c) => c.args[1] === 'fill')!;
    assert.equal(fill.input, 'protocol=https\nhost=github.com\nusername=bob\n\n');
    assert.equal(fill.env?.GCM_INTERACTIVE, 'never', 'reading the saved login never opens anything');
    assert.ok(!JSON.stringify(s.calls.map((c) => c.args)).includes(SECRET), 'the token is in no argument');
    assert.ok(!JSON.stringify(s.calls.map((c) => c.env)).includes(SECRET), 'and in no environment');
  });

  it('says so when the credential manager is missing, the sign-in times out, fails, is cancelled, or the login cannot be read back', async () => {
    const no = await githubTokenViaGit({ run: fake({ lists: [undefined] }).run });
    assert.deepEqual([no.ok, !no.ok && no.code], [false, 'no_manager']);
    const late = await githubTokenViaGit({ run: fake({ login: { code: 1, timedOut: true } }).run });
    assert.deepEqual([late.ok, !late.ok && late.code], [false, 'timed_out']);
    const bad = await githubTokenViaGit({ run: fake({ login: { code: 1 } }).run });
    assert.deepEqual([bad.ok, !bad.ok && bad.code], [false, 'failed']);
    const ac = new AbortController();
    ac.abort();
    const stop = await githubTokenViaGit({ run: fake().run, signal: ac.signal });
    assert.deepEqual([stop.ok, !stop.ok && stop.code], [false, 'cancelled']);
    const none = await githubTokenViaGit({ run: fake({ fill: 'protocol=https\nhost=github.com\n' }).run });
    assert.deepEqual([none.ok, !none.ok && none.code], [false, 'no_token']);
  });

  it('a failure message never contains the token', async () => {
    const r = await githubTokenViaGit({ run: fake({ fill: 'protocol=https\nhost=github.com\n' }).run });
    assert.ok(!r.ok && !r.message.includes(SECRET));
  });
});
