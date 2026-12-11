import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocateFolder, insideRoot, isSafeBranchName, managedFolderName, normalizeRepoUrl, parseBranchList, parseLsRemote, pickDefaultBranch, validateRepoUrl } from '../src/repo-source.ts';

test('a plain https link to a public host is accepted and tidied; the owner and name are read from it', () => {
  assert.deepEqual(validateRepoUrl(' https://GitHub.com/acme/shop-backend.git '), { ok: true, url: 'https://github.com/acme/shop-backend', host: 'github.com', owner: 'acme', name: 'shop-backend' });
  assert.deepEqual(validateRepoUrl('https://gitlab.com/group/sub/proj'), { ok: true, url: 'https://gitlab.com/group/sub/proj', host: 'gitlab.com', owner: 'sub', name: 'proj' });
});

test('everything git could treat specially is refused: other protocols, options, credentials, addresses, hidden characters', () => {
  const bad: [string, RegExp][] = [
    ['file:///etc/passwd', /https/], ['ssh://git@github.com/a/b', /https/], ['git@github.com:a/b.git', /https/], ['ext::sh -c id', /https|spaces/], ['ftp://x.example.com/a/b', /https/], ['http://github.com/a/b', /https/],
    ['https://user:pass@github.com/a/b', /passwords/], ['https://token@github.com/a/b', /passwords/],
    ['--upload-pack=touch x', /https/], ['-c core.x=y', /https/],
    ['https://github.com/a/b c', /spaces/], ['https://github.com/a/b\nx', /spaces/],['https://github.com/a/b\u0007', /spaces/],
    ['https://127.0.0.1/a/b', /name, not an address/], ['https://10.0.0.5/a/b', /name, not an address/], ['https://[::1]/a/b', /name, not an address|public/], ['https://localhost/a/b', /public/], ['https://printer.local/a/b', /public/], ['https://intranet/a/b', /public/],
    ['https://github.com/a', /should look like/], ['https://github.com/', /should look like/],
    ['https://github.com/a/b?x=1', /without/], ['https://github.com/a/b#frag', /without/],
    ['https://github.com/a/../b', /characters|should look/], ['https://github.com/a/b%20c', /characters/],
    ['', /Paste/], ['x'.repeat(301), /too long/],
  ];
  for (const [url, why] of bad) {
    const r = validateRepoUrl(url);
    assert.equal(r.ok, false, `${JSON.stringify(url)} must be refused`);
    if (!r.ok && url.trim() !== '' ) assert.match(r.reason, why, `${JSON.stringify(url)}: ${r.reason}`);
  }
});

test('the same repository spelled differently is recognised as one', () => {
  assert.equal(normalizeRepoUrl('https://GitHub.com/Acme/Shop.git'), normalizeRepoUrl('https://github.com/acme/shop'));
});

test('a clone lives in a folder named from owner and name, only safe characters, never . or .., with a counter on collision', () => {
  assert.equal(managedFolderName('acme', 'shop-backend'), 'acme-shop-backend');
  assert.equal(managedFolderName('..', '..'), 'repository');
  assert.equal(managedFolderName('a b/c', 'd*e'), 'a-b-c-d-e');
  assert.ok(managedFolderName('x'.repeat(200), 'y'.repeat(200)).length <= 80);
  const root = 'D:\\data\\repos';
  const taken = new Set<string>();
  const first = allocateFolder(root, 'acme', 'shop', (p) => taken.has(p));
  assert.match(first, /acme-shop$/);
  taken.add(first);
  assert.match(allocateFolder(root, 'acme', 'shop', (p) => taken.has(p)), /acme-shop-2$/);
  assert.equal(insideRoot(root, first), true);
});

test('only a path strictly inside the managed root counts as inside it (so cleanup can never reach anything else)', () => {
  const root = 'D:\\data\\repos';
  assert.equal(insideRoot(root, 'D:\\data\\repos\\acme-shop'), true);
  assert.equal(insideRoot(root, 'D:\\data\\repos'), false, 'not the root itself');
  assert.equal(insideRoot(root, 'D:\\data'), false);
  assert.equal(insideRoot(root, 'D:\\data\\repos\\..\\other'), false);
  assert.equal(insideRoot(root, 'D:\\Coding\\shop'), false);
  assert.equal(insideRoot(root, 'D:\\data\\repos-evil\\x'), false, 'a sibling that starts with the same letters is not inside');
});

test('ls-remote output gives every branch and the default; an empty repository gives none', () => {
  const out = 'ref: refs/heads/main\tHEAD\n8014c35aa1\tHEAD\n8014c35aa1\trefs/heads/main\nbeef000111\trefs/heads/feature/login\nbeef000111\trefs/tags/v1\n';
  assert.deepEqual(parseLsRemote(out), { branches: ['main', 'feature/login'], defaultBranch: 'main' });
  assert.deepEqual(parseLsRemote(''), { branches: [] });
  assert.deepEqual(parseLsRemote('garbage\n--upload-pack\n'), { branches: [] });
});

test('a local branch listing puts local branches first, merges remote-only ones without the origin/ prefix, drops HEAD', () => {
  assert.deepEqual(parseBranchList('refs/heads/main\nrefs/heads/develop\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main\nrefs/remotes/origin/release/1.0\nrefs/tags/v1\n'), ['main', 'develop', 'release/1.0']);
  assert.deepEqual(parseBranchList('refs/heads/--bad\nrefs/heads/ok'), ['ok'], 'an unsafe name is dropped');
  assert.deepEqual(parseBranchList(''), []);
});

test('the default branch is what git says, else main, else master, else the first one', () => {
  assert.equal(pickDefaultBranch(['dev', 'main'], 'dev'), 'dev');
  assert.equal(pickDefaultBranch(['dev', 'main']), 'main');
  assert.equal(pickDefaultBranch(['dev', 'master']), 'master');
  assert.equal(pickDefaultBranch(['trunk', 'x']), 'trunk');
  assert.equal(pickDefaultBranch([], 'main'), undefined);
  assert.equal(pickDefaultBranch(['infra-cleanup', 'main', 'development'], 'infra-cleanup'), 'main', 'an odd default (or a checked-out working branch) never beats main');
  assert.equal(pickDefaultBranch(['infra-cleanup', 'development'], 'infra-cleanup'), 'development');
  assert.equal(pickDefaultBranch(['main', 'development'], 'development'), 'development', 'a usual default is kept');
  assert.equal(pickDefaultBranch(['a-feature', 'b-feature'], 'b-feature'), 'b-feature', 'with no usual main line the repository default is used');
  assert.equal(pickDefaultBranch(['a'], 'gone'), 'a');
});

test('a branch name is passed to git only when it is plain: no options, no traversal, no odd characters', () => {
  for (const ok of ['main', 'feature/login', 'release-1.0', 'v1_2', 'a']) assert.equal(isSafeBranchName(ok), true, ok);
  for (const bad of ['', '-x', '--upload-pack=x', 'a..b', 'a b', 'x;rm', 'a//b', 'b/', 'x.lock', '$(id)', '../x', 'a\nb']) assert.equal(isSafeBranchName(bad), false, JSON.stringify(bad));
});

test('a repository with hundreds of branches keeps them all, and its default branch even past any cap', () => {
  const lines = ['ref: refs/heads/main\tHEAD'];
  for (let i = 0; i < 704; i++) lines.push(`${'a'.repeat(40)}\trefs/heads/Infra-${String(i).padStart(3, '0')}`);
  lines.push(`${'b'.repeat(40)}\trefs/heads/main`);
  const r = parseLsRemote(lines.join('\n'));
  assert.equal(r.branches.length, 705);
  assert.ok(r.branches.includes('main'));
  assert.equal(pickDefaultBranch(r.branches, r.defaultBranch), 'main', 'main, not the first branch alphabetically');
  const onlyHead = parseLsRemote(['ref: refs/heads/main\tHEAD', `${'a'.repeat(40)}\trefs/heads/x`].join('\n'));
  assert.deepEqual([...onlyHead.branches].sort(), ['main', 'x'], 'a default that was not listed is still kept');
});
