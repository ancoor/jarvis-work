import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Git, gitBaseEnv, minimalEnv, type Exec } from '../src/index.ts';

const SECRETS = { JARVIS_MASTER_KEY_HEX: 'deadbeef', JARVIS_API_TOKEN: 'tok', ANTHROPIC_API_KEY: 'sk-secret', GITHUB_TOKEN: 'ghp_secret' };

test('git gets only what it needs to run, with prompts off, and none of JARVIS\'s own secrets', () => {
  const env = gitBaseEnv({}, { PATH: 'p', USERPROFILE: 'C:\\Users\\me', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\me', USERNAME: 'me', ...SECRETS });
  assert.equal(env['PATH'], 'p');
  assert.equal(env['USERPROFILE'], 'C:\\Users\\me', 'the owner\'s own git configuration (and so their credential helper) is found');
  assert.equal(env['HOMEDRIVE'], 'C:');
  assert.equal(env['GIT_TERMINAL_PROMPT'], '0', 'never waits for typing');
  assert.equal(env['GCM_INTERACTIVE'], 'never', 'never opens a sign-in window');
  assert.equal(env['GIT_ASKPASS'], '');
  for (const k of Object.keys(SECRETS)) assert.equal(env[k], undefined, `${k} must not reach git`);
  assert.equal(gitBaseEnv({ EXTRA: '1' }, {})['EXTRA'], '1');
  assert.equal(minimalEnv({ ...SECRETS, PATH: 'p' })['ANTHROPIC_API_KEY'], undefined);
});

test('the fetch that happens before a build, and the push after it, run with that environment and not with the whole process environment', async () => {
  const seen: { args: string[]; env?: NodeJS.ProcessEnv }[] = [];
  const prev = { ...process.env };
  Object.assign(process.env, SECRETS);
  try {
    const x: Exec = async (_cmd, args, opts) => {
      seen.push({ args, ...(opts?.env ? { env: opts.env } : {}) });
      if (args[0] === 'rev-parse') return { code: 0, stdout: 'abc123\n', stderr: '', timedOut: false };
      return { code: 0, stdout: 'https://github.com/a/b\n', stderr: '', timedOut: false };
    };
    const git = new Git(x);
    await git.resolveSource('D:\\repo', 'main', true);
    await git.push('D:\\wt', 'jarvis/x-1', { GIT_CONFIG_COUNT: '1' });
  } finally {
    for (const k of Object.keys(SECRETS)) if (prev[k] === undefined) delete process.env[k];
  }
  const fetch = seen.find((s) => s.args[0] === 'fetch')!;
  const push = seen.find((s) => s.args[0] === 'push')!;
  for (const call of [fetch, push]) {
    assert.ok(call.env, `${call.args[0]} is given an environment`);
    for (const k of Object.keys(SECRETS)) assert.equal(call.env![k], undefined, `${call.args[0]} does not get ${k}`);
    assert.equal(call.env!['GIT_TERMINAL_PROMPT'], '0');
    assert.equal(call.env!['GCM_INTERACTIVE'], 'never');
  }
  assert.equal(push.env!['GIT_CONFIG_COUNT'], '1', 'the GitHub token path the push already used is kept');
});
