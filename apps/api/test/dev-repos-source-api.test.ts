/** Adding a repository by folder or link, with the branch work starts from, over HTTP with real git in temp folders (no network). */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { exec } from '@jarvis/dev-workforce';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { DevRepoRegistry } from '../src/dev-repos.ts';
import { cloneUrl, explainRemoteError, remoteEnv } from '../src/dev-github.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
let server: Server;
let base: string;
let dir: string;
let reposDir: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
const git = async (cwd: string, ...args: string[]) => { const r = await exec('git', args, { cwd, timeoutMs: 30_000 }); assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`); };
async function makeRepo(name: string, branches: string[] = []): Promise<string> {
  const p = join(dir, name);
  await exec('git', ['init', '-b', 'main', p], { timeoutMs: 30_000 });
  await git(p, 'config', 'user.email', 't@t');
  await git(p, 'config', 'user.name', 't');
  await writeFile(join(p, 'a.txt'), 'one\n');
  await git(p, 'add', '-A');
  await git(p, 'commit', '-m', 'init');
  for (const b of branches) await git(p, 'branch', b);
  return p;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jsrc-'));
  // A plain folder must not be mistaken for part of some repository that happens to enclose the temp folder on this machine.
  process.env['GIT_CEILING_DIRECTORIES'] = tmpdir();
  reposDir = join(dir, 'managed-repos');
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, devRepos: new DevRepoRegistry(dir), reposDir } as unknown as Services;
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
});
after(() => { server?.close(); });

const inspect = (q: string) => api('GET', `/api/v1/dev/repos/inspect?${q}`);

describe('inspecting a folder or a link (reads only)', () => {
  it('a folder gives its branches, local first, and main as the default; a path pasted with quotes works', async () => {
    const p = await makeRepo('shop', ['develop', 'release/1.0']);
    const r = await inspect(`path=${encodeURIComponent(`"${p}"`)}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.kind, 'folder');
    assert.deepEqual([...r.body.branches].sort(), ['develop', 'main', 'release/1.0']);
    assert.equal(r.body.defaultBranch, 'main');
    assert.equal(r.body.name, 'shop');
    await git(p, 'checkout', 'develop');
    assert.equal((await inspect(`path=${encodeURIComponent(p)}`)).body.defaultBranch, 'main', 'checking out another branch does not change the default');
  });

  it('a missing folder, a plain folder and a repository with no commits each get their own plain answer', async () => {
    const plain = join(dir, 'plain');
    await mkdir(plain);
    const empty = join(dir, 'empty');
    await exec('git', ['init', '-b', 'main', empty], { timeoutMs: 30_000 });
    assert.match((await inspect(`path=${encodeURIComponent(join(dir, 'nope'))}`)).body.error.message, /can't find that folder/);
    assert.match((await inspect(`path=${encodeURIComponent(plain)}`)).body.error.message, /isn't a git repository yet.*git init.*repository link/);
    assert.match((await inspect(`path=${encodeURIComponent(empty)}`)).body.error.message, /no commits yet/);
    assert.equal((await inspect('')).status, 400);
  });

  it('a link that is not a plain https link to a public host is refused before git is run', async () => {
    for (const url of ['file:///etc/passwd', 'ssh://git@github.com/a/b', 'git@github.com:a/b.git', 'https://user:pw@github.com/a/b', 'https://127.0.0.1/a/b', '--upload-pack=x']) {
      const r = await inspect(`url=${encodeURIComponent(url)}`);
      assert.equal(r.status, 400, url);
      assert.ok(typeof r.body.error.message === 'string' && r.body.error.message.length > 5, url);
    }
  });
});

describe('adding by folder, with the branch work starts from', () => {
  it('the chosen branch is saved with the repository; with none chosen the current branch is used; an unknown branch is refused', async () => {
    const p = await makeRepo('tools', ['develop']);
    const bad = await api('POST', '/api/v1/dev/repos', { source: 'folder', path: p, name: 'tools', sourceBranch: 'nope' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message, /"nope" is not in this repository/);
    const opt = await api('POST', '/api/v1/dev/repos', { source: 'folder', path: p, sourceBranch: '--upload-pack=x' });
    assert.equal(opt.status, 400, 'an option-looking branch never reaches git');
    const ok = await api('POST', '/api/v1/dev/repos', { source: 'folder', path: p, name: 'tools', sourceBranch: 'develop' });
    assert.equal(ok.status, 201);
    assert.deepEqual([ok.body.source, ok.body.sourceBranch, ok.body.name], ['folder', 'develop', 'tools']);
    const dup = await api('POST', '/api/v1/dev/repos', { source: 'folder', path: p, sourceBranch: 'main' });
    assert.match(dup.body.error.message, /already added/);
    const q = await makeRepo('api-svc');
    const dflt = await api('POST', '/api/v1/dev/repos', { source: 'folder', path: q });
    assert.equal(dflt.status, 201);
    assert.deepEqual([dflt.body.sourceBranch, dflt.body.name], ['main', 'api-svc'], 'no branch chosen: the current one; no name: the folder\'s');
  });

  it('a repository that is not a git repository is not added, and says what to do', async () => {
    const plain = join(dir, 'plain2');
    await mkdir(plain);
    const r = await api('POST', '/api/v1/dev/repos', { source: 'folder', path: plain, name: 'x' });
    assert.equal(r.status, 400);
    assert.match(r.body.error.message, /git init/);
    assert.ok(!(await api('GET', '/api/v1/dev/repos')).body.some((e: { path: string }) => e.path === plain));
  });
});

describe('changing the source branch later, and noticing when it is gone', () => {
  it('lists the branches, flags a source branch that no longer exists, and accepts only a branch that is there', async () => {
    const p = await makeRepo('lib', ['develop', 'hotfix']);
    const added = (await api('POST', '/api/v1/dev/repos', { source: 'folder', path: p, name: 'lib', sourceBranch: 'hotfix' })).body;
    const fine = await api('GET', `/api/v1/dev/repos/${added.id}/branches`);
    assert.deepEqual([fine.body.sourceBranch, fine.body.missing], ['hotfix', false]);
    await git(p, 'branch', '-D', 'hotfix');
    const gone = await api('GET', `/api/v1/dev/repos/${added.id}/branches`);
    assert.equal(gone.body.missing, true, 'the branch is missing, so the screen can ask for another');
    assert.ok(gone.body.branches.includes('develop'));
    assert.equal((await api('POST', `/api/v1/dev/repos/${added.id}/source-branch`, { branch: 'hotfix' })).status, 400);
    assert.equal((await api('POST', `/api/v1/dev/repos/${added.id}/source-branch`, { branch: '--x' })).status, 400);
    const set = await api('POST', `/api/v1/dev/repos/${added.id}/source-branch`, { branch: 'develop' });
    assert.equal(set.body.sourceBranch, 'develop');
    assert.equal((await api('GET', `/api/v1/dev/repos/${added.id}/branches`)).body.missing, false);
    assert.equal((await api('POST', '/api/v1/dev/repos/nope/source-branch', { branch: 'main' })).status, 404);
  });
});

describe('adding by link', () => {
  it('a bad link is refused and nothing is added or created', async () => {
    const before = (await api('GET', '/api/v1/dev/repos')).body.length;
    for (const url of ['http://github.com/a/b', 'file:///x', 'https://github.com/a']) {
      const r = await api('POST', '/api/v1/dev/repos', { source: 'url', url, name: 'x' });
      assert.equal(r.status, 400, url);
    }
    assert.equal((await api('GET', '/api/v1/dev/repos')).body.length, before);
    assert.equal(existsSync(reposDir), false, 'no folder was created for a refused link');
  });

  it('a clone that fails removes the folder it made, and a folder that already exists is never touched or deleted', async () => {
    const root = join(dir, 'clone-root');
    const folder = join(root, 'acme-shop');
    await assert.rejects(cloneUrl('https://repo.invalid/acme/shop', folder, root, { host: 'repo.invalid' }), (e: Error) => /reach that repository|needs access|Could not|couldn/i.test(e.message) || e.message.length > 5);
    assert.equal(existsSync(folder), false, 'the folder this clone created is gone after the failure');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'keep.txt'), 'mine\n');
    await assert.rejects(cloneUrl('https://repo.invalid/acme/shop', folder, root, { host: 'repo.invalid' }));
    assert.equal(existsSync(join(folder, 'keep.txt')), true, 'someone else\'s folder is left exactly as it was');
    await assert.rejects(cloneUrl('https://repo.invalid/a/b', join(dir, 'elsewhere'), root, { host: 'repo.invalid' }), /cannot be stored there/);
    await assert.rejects(cloneUrl('https://repo.invalid/a/b', root, root, { host: 'repo.invalid' }), /cannot be stored there/, 'never the root itself');
  });
});

describe('talking to a remote safely', () => {
  it('git is told to speak only https, never to prompt, and the token is only for github.com and never in an argument', () => {
    const anon = remoteEnv('gitlab.com');
    assert.equal(anon['GIT_ALLOW_PROTOCOL'], 'https');
    assert.equal(anon['GIT_TERMINAL_PROMPT'], '0');
    assert.equal(anon['GIT_CONFIG_COUNT'], '1');
    assert.equal(anon['GIT_CONFIG_KEY_0'], 'http.followRedirects');
    const other = remoteEnv('gitlab.com', 'ghp_secret');
    assert.ok(!JSON.stringify(other).includes('ghp_secret') && !JSON.stringify(other).includes(Buffer.from('x-access-token:ghp_secret').toString('base64')), 'no token is sent to another host');
    const gh = remoteEnv('github.com', 'ghp_secret');
    assert.equal(gh['GIT_CONFIG_COUNT'], '2');
    assert.equal(gh['GIT_CONFIG_KEY_1'], 'http.https://github.com/.extraheader');
    assert.ok(gh['GIT_CONFIG_VALUE_1']!.startsWith('AUTHORIZATION: basic '));
  });

  it('git\'s complaints become advice, and a token in them is hidden', () => {
    assert.match(explainRemoteError('fatal: could not read Username for \'https://github.com\': terminal prompts disabled'), /needs access/);
    assert.match(explainRemoteError('remote: Repository not found.\nfatal: repository not found'), /needs access/);
    assert.match(explainRemoteError('fatal: unable to access \'https://x/\': Could not resolve host: x'), /couldn't reach/);
    assert.equal(explainRemoteError('weird failure\nmore'), 'weird failure');
    assert.ok(!explainRemoteError('fatal: AUTHORIZATION: basic eC1hY2Nlc3MtdG9rZW46c2VjcmV0 problem').includes('eC1hY2Nlc3MtdG9rZW46c2VjcmV0'));
  });
});

describe('git login over HTTP', () => {
  const login = (body: unknown) => api('POST', '/api/v1/dev/git-login', body);

  it('refuses input that could not be a login, saying why in plain words, and never echoes what was typed', async () => {
    const secret = 'ghp_NeverEchoMe999';
    const cases: [unknown, RegExp][] = [
      [{ host: 'github.com', username: 'alice', password: `${secret}\nhost=evil.example.com`, url: 'https://github.com/a/b' }, /one line/],
      [{ host: 'localhost', username: 'alice', password: secret, url: 'https://github.com/a/b' }, /public git host/],
      [{ host: 'github.com', username: '', password: secret, url: 'https://github.com/a/b' }, /username/],
      [{ host: 'github.com', username: 'alice', password: secret, url: 'https://evil.example.com/a/b' }, /same host/],
      [{ host: 'github.com:8080', username: 'alice', password: secret, url: 'https://github.com/a/b' }, /not a host name/],
    ];
    for (const [body, why] of cases) {
      const r = await login(body);
      assert.equal(r.status, 400);
      assert.equal(r.body.error.code, 'invalid');
      assert.match(r.body.error.message, why);
      assert.ok(!JSON.stringify(r.body).includes(secret), 'the secret is never in the answer');
    }
  });

  it('needs the API token like every other route', async () => {
    const res = await fetch(base + '/api/v1/dev/git-login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ host: 'github.com' }) });
    assert.equal(res.status, 401);
  });
});

describe('telling a missing login from other trouble', () => {
  it('git\'s different ways of saying "you need to sign in" all count, and a network failure does not', async () => {
    const { classifyRemoteError } = await import('../src/dev-github.ts');
    for (const s of [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      'remote: Invalid username or password.\nfatal: Authentication failed for \'https://x/\'',
      'fatal: unable to access \'https://x/\': The requested URL returned error: 403',
      'remote: Repository not found.\nfatal: repository \'https://github.com/a/b/\' not found',
      'fatal: HTTP 401 from server',
    ]) assert.equal(classifyRemoteError(s), 'needs_access', s);
    assert.equal(classifyRemoteError('fatal: unable to access \'https://x/\': Could not resolve host: x'), 'unreachable');
    assert.equal(classifyRemoteError('fatal: something odd happened'), 'other');
    assert.equal(classifyRemoteError(''), 'other');
  });
});
