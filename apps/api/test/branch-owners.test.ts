import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { exec, gitBaseEnv, type Exec } from '@jarvis/dev-workforce';
import { createBranchOwners, emailIsMine, mineFrom, parseTips, type Identity } from '../src/branch-owners.ts';

const me: Identity = { emails: ['Me@Example.com'], names: ['Mia Rivers'], accounts: ['mia-r'] };

describe('who a commit belongs to', () => {
  it('matches my configured email in any case, and my GitHub no-reply addresses (with or without the numeric id)', () => {
    assert.ok(emailIsMine('me@example.com', me));
    assert.ok(emailIsMine('<ME@EXAMPLE.COM>', me));
    assert.ok(emailIsMine('1234+mia-r@users.noreply.github.com', me));
    assert.ok(emailIsMine('mia-r@users.noreply.github.com', me));
  });
  it('does not match somebody else, a lookalike account, or nothing', () => {
    assert.ok(!emailIsMine('other@example.com', me));
    assert.ok(!emailIsMine('9+mia-r2@users.noreply.github.com', me));
    assert.ok(!emailIsMine('1+mia-r@users.noreply.github.com.evil.io', me));
    assert.ok(!emailIsMine('', me));
    assert.ok(!emailIsMine('x@y.z', { emails: [], names: [], accounts: [] }));
  });
});

describe('reading branch tips', () => {
  const out = [
    'refs/heads/infra\t<me@example.com>\tMia',
    'refs/remotes/origin/infra\t<someone@else.com>\tSam',
    'refs/remotes/origin/feature/x\t<sam@else.com>\tSam',
    'refs/remotes/origin/HEAD\t<sam@else.com>\tSam',
    'refs/remotes/origin/mine-remote\t<mia@elsewhere.com>\tMia Rivers',
    'refs/heads/bad name\t<me@example.com>\tMia',
  ].join('\n');
  it('uses the local branch when there is one, origin\'s otherwise, never HEAD or unsafe names', () => {
    const tips = parseTips(out, 'refs/remotes/origin/');
    assert.deepEqual(tips.map((t) => t.branch).sort(), ['feature/x', 'infra', 'mine-remote']);
    assert.equal(tips.find((t) => t.branch === 'infra')!.email, 'me@example.com');
  });
  it('mine = tip written by my email, or by my name', () => {
    assert.deepEqual(mineFrom(parseTips(out, 'refs/remotes/origin/'), me).sort(), ['infra', 'mine-remote']);
  });
});

describe('with a real repository', () => {
  it('finds the branches whose newest commit is mine, in a folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'jown-'));
    const env = { ...gitBaseEnv(), GIT_CONFIG_NOSYSTEM: '1', HOME: dir, USERPROFILE: dir };
    const git = (args: string[], who = 'me') => exec('git', args, { cwd: dir, env: { ...env, GIT_AUTHOR_NAME: who === 'me' ? 'Mia' : 'Sam', GIT_AUTHOR_EMAIL: `${who}@example.com`, GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x.x' }, timeoutMs: 30_000 });
    await git(['init', '-q', '-b', 'main']);
    await git(['config', 'user.email', 'me@example.com']);
    await writeFile(join(dir, 'a.txt'), '1');
    await git(['add', '.']);
    await git(['commit', '-q', '-m', 'first'], 'sam');
    await git(['checkout', '-q', '-b', 'mine']);
    await writeFile(join(dir, 'b.txt'), '2');
    await git(['add', '.']);
    await git(['commit', '-q', '-m', 'second'], 'me');
    await git(['checkout', '-q', '-b', 'theirs', 'main']);
    await writeFile(join(dir, 'c.txt'), '3');
    await git(['add', '.']);
    await git(['commit', '-q', '-m', 'third'], 'sam');
    const run: Exec = (cmd, args, opts) => exec(cmd, args, { ...opts, env: { ...opts?.env, HOME: dir, USERPROFILE: dir, GIT_CONFIG_NOSYSTEM: '1' } });
    assert.deepEqual(await createBranchOwners(run).inFolder(dir), ['mine']);
  });

  it('a folder that is not a repository, or git failing, gives no branches rather than an error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'jown-none-'));
    assert.deepEqual(await createBranchOwners().inFolder(dir), []);
    const broken: Exec = async () => { throw new Error('boom'); };
    assert.deepEqual(await createBranchOwners(broken).atLink('https://github.com/a/b', {}), []);
  });
});
