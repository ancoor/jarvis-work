import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canSignInWithBrowser, cleanPath, errorInfo, hostLabel, loginFailure, nameFromPath, repoAddError } from '../src/repo-add.ts';

test('a pasted path is tidied: spaces and the quotes Windows adds around "Copy as path" are removed', () => {
  assert.equal(cleanPath('  "D:\\Coding\\shop-backend"  '), 'D:\\Coding\\shop-backend');
  assert.equal(cleanPath("'/home/me/shop'"), '/home/me/shop');
  assert.equal(cleanPath('D:\\a b\\c'), 'D:\\a b\\c', 'spaces inside a path stay');
  assert.equal(cleanPath('   '), '');
});

test('the suggested name is the folder\'s own name, with or without a trailing slash, on either kind of path', () => {
  assert.equal(nameFromPath('D:\\Coding\\shop-backend'), 'shop-backend');
  assert.equal(nameFromPath('D:\\Coding\\shop-backend\\'), 'shop-backend');
  assert.equal(nameFromPath('"/home/me/api/"'), 'api');
  assert.equal(nameFromPath('D:\\'), '', 'a drive alone has no name');
  assert.equal(nameFromPath(''), '');
});

test('server errors become plain advice; unknown ones are shown as written, one line, never long', () => {
  assert.match(repoAddError('D:\\x is not inside a git repository.'), /isn't a git repository/);
  assert.match(repoAddError('spawn git ENOENT'), /can't find that folder/);
  assert.equal(repoAddError('Something specific happened\nat stack frame 1'), 'Something specific happened');
  assert.ok(repoAddError('x'.repeat(500)).length <= 241);
  assert.equal(repoAddError(''), 'The repository could not be added.');
});

test('the server\'s error body is read into its code, message and details; plain text stays a message', () => {
  assert.deepEqual(errorInfo(JSON.stringify({ error: { code: 'needs_access', message: 'This repository needs access.', details: { host: 'github.com', helper: true } } })), { message: 'This repository needs access.', code: 'needs_access', details: { host: 'github.com', helper: true } });
  assert.deepEqual(errorInfo(JSON.stringify({ error: { code: 'bad_request', message: 'No.' } })), { message: 'No.', code: 'bad_request' });
  assert.deepEqual(errorInfo('plain failure'), { message: 'plain failure' });
  assert.deepEqual(errorInfo('{"error":{"message":5}}'), { message: '{"error":{"message":5}}' });
  assert.deepEqual(errorInfo(JSON.stringify({ error: { code: 'x', message: 'm', details: { host: 7, helper: 'yes' } } })), { message: 'm', code: 'x' }, 'details of the wrong type are ignored');
});

test('a login that was not accepted says so in plain words, naming the host; other trouble keeps the words of the server', () => {
  assert.equal(loginFailure('github.com', 'login_rejected', 'x'), "github.com didn't accept that login. Check the username and token.");
  assert.equal(loginFailure('git.example.com', 'login_rejected', 'x'), "git.example.com didn't accept that login. Check the username and password or token.");
  assert.equal(loginFailure('github.com', 'rate_limited', 'Too many sign-in attempts. Wait a minute and try again.'), 'Too many sign-in attempts. Wait a minute and try again.');
  assert.equal(loginFailure('github.com', 'invalid', 'Enter your username.'), 'Enter your username.');
});

test('the browser is offered only on hosts whose sign-in page the credential helper can open, and hosts get friendly names', () => {
  assert.ok(canSignInWithBrowser('github.com') && canSignInWithBrowser(' GitLab.com '));
  assert.ok(!canSignInWithBrowser('git.example.com') && !canSignInWithBrowser(''));
  assert.equal(hostLabel('github.com'), 'GitHub');
  assert.equal(hostLabel('git.example.com'), 'git.example.com');
});
