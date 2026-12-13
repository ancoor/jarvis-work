import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { exec, gitBaseEnv, type Exec } from '@jarvis/dev-workforce';
import { approveText, browserSupported, checkLogin, createGitLogin, rejectText } from '../src/git-login.ts';

const SECRET = 'ghp_S3cretToken123';
const URL = 'https://github.com/acme/private-repo';
const good = { host: 'github.com', username: 'alice', password: SECRET, url: URL };

interface Call { cmd: string; args: string[]; input?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }
/** A git that records every call and answers from a script. */
function spy(o: { helper?: string; approve?: 'ok' | 'throw' } = {}): { run: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const run: Exec = async (cmd, args, opts) => {
    calls.push({ cmd, args, ...(opts?.input !== undefined ? { input: opts.input } : {}), ...(opts?.env ? { env: opts.env } : {}), ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) });
    if (args[0] === 'config') return { code: o.helper === undefined ? 0 : o.helper ? 0 : 1, stdout: o.helper === undefined ? 'manager\n' : o.helper, stderr: '', timedOut: false };
    if (args[0] === 'credential' && args[1] === 'approve' && o.approve === 'throw') throw new Error(`spawn failed with ${SECRET}`);
    return { code: 0, stdout: '', stderr: '', timedOut: false };
  };
  return { run, calls };
}
const verifier = (...answers: boolean[]) => { const q = [...answers]; return async () => (q.length ? q.shift()! : false); };
const kinds = (calls: Call[]) => calls.map((c) => (c.args[0] === 'credential' ? `credential ${c.args[1]}` : c.args[0]));

describe('checking what is typed before anything runs', () => {
  it('accepts a plain host, a username, a one-line token and a link on that same host', () => {
    assert.deepEqual(checkLogin(good), { ok: true, host: 'github.com', username: 'alice', password: SECRET, url: URL });
    assert.equal((checkLogin({ ...good, host: ' GitHub.com ', username: '  alice ' }) as { host: string }).host, 'github.com');
  });

  it('refuses a line break or NUL in the username or password: it could add "host=" lines to what git reads', () => {
    for (const password of ['x\nhost=evil.example.com', 'x\r\nhost=evil', 'x\0y']) assert.equal(checkLogin({ ...good, password }).ok, false, JSON.stringify(password));
    assert.equal(checkLogin({ ...good, username: 'alice\nhost=evil.example.com' }).ok, false);
    assert.equal(checkLogin({ ...good, password: '' }).ok, false);
    assert.equal(checkLogin({ ...good, username: '   ' }).ok, false);
    assert.equal(checkLogin({ ...good, password: 'x'.repeat(2001) }).ok, false);
  });

  it('refuses a host with a port, credentials, a path, an address, localhost or a private name, and a link on another host', () => {
    for (const host of ['github.com:8080', 'user@github.com', 'github.com/x', '127.0.0.1', '10.0.0.5', 'localhost', 'printer.local', 'intranet', '', '-x.com', 'a b.com']) assert.equal(checkLogin({ ...good, host }).ok, false, host);
    assert.equal(checkLogin({ ...good, url: 'https://evil.example.com/a/b' }).ok, false, 'a login for one host is never sent for a link on another');
    assert.equal(checkLogin({ ...good, url: 'http://github.com/a/b' }).ok, false);
    assert.equal(checkLogin({ ...good, url: 'file:///etc/passwd' }).ok, false);
    assert.equal(checkLogin({ host: 5, username: 1, password: 2, url: 3 }).ok, false);
  });

  it('builds the text git reads only from checked values, and rejects exactly one host and one username', () => {
    assert.equal(approveText('github.com', 'alice', SECRET), `protocol=https\nhost=github.com\nusername=alice\npassword=${SECRET}\n\n`);
    assert.equal(rejectText('github.com', 'alice'), 'protocol=https\nhost=github.com\nusername=alice\n\n');
    assert.ok(!rejectText('github.com', 'alice').includes('password'));
  });
});

describe('signing in', () => {
  it('with no credential helper nothing is saved and nothing is run that would save', async () => {
    const s = spy({ helper: '' });
    const r = await createGitLogin({ run: s.run, verify: verifier(true) }).login(good);
    assert.deepEqual([r.ok, !r.ok && r.code], [false, 'no_helper']);
    assert.ok(!kinds(s.calls).includes('credential approve'));
  });

  it('if git can already read the repository, the owner\'s saved login is left alone', async () => {
    const s = spy();
    const r = await createGitLogin({ run: s.run, verify: verifier(true) }).login(good);
    assert.deepEqual(r, { ok: true, already: true });
    assert.deepEqual(kinds(s.calls), ['config'], 'no approve and no reject');
  });

  it('a working login is saved through the helper with the secret only on standard input, then verified', async () => {
    const s = spy();
    const r = await createGitLogin({ run: s.run, verify: verifier(false, true) }).login(good);
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(kinds(s.calls), ['config', 'credential approve']);
    const approve = s.calls.find((c) => c.args[1] === 'approve')!;
    assert.equal(approve.input, approveText('github.com', 'alice', SECRET));
    for (const c of s.calls) {
      assert.ok(!c.args.join(' ').includes(SECRET), `${c.args[0]}: the secret is not in the arguments`);
      assert.ok(!JSON.stringify(c.env ?? {}).includes(SECRET), `${c.args[0]}: the secret is not in the environment`);
    }
  });

  it('a login that does not work is removed again, naming exactly that host and username, and the answer never contains the secret', async () => {
    const s = spy();
    const r = await createGitLogin({ run: s.run, verify: verifier(false, false) }).login(good);
    assert.deepEqual([r.ok, !r.ok && r.code], [false, 'login_rejected']);
    assert.ok(!JSON.stringify(r).includes(SECRET));
    assert.deepEqual(kinds(s.calls), ['config', 'credential approve', 'credential reject']);
    const reject = s.calls.find((c) => c.args[1] === 'reject')!;
    assert.equal(reject.input, 'protocol=https\nhost=github.com\nusername=alice\n\n');
    assert.ok(!(reject.input ?? '').includes(SECRET));
  });

  it('a git failure while saving is a plain refusal that does not leak the secret from the error', async () => {
    const s = spy({ approve: 'throw' });
    const r = await createGitLogin({ run: s.run, verify: verifier(false) }).login(good);
    assert.equal(r.ok, false);
    assert.ok(!JSON.stringify(r).includes(SECRET), 'the error text had the secret in it; the answer must not');
  });

  it('input with a line break is refused before git is run at all', async () => {
    const s = spy();
    const r = await createGitLogin({ run: s.run, verify: verifier(true) }).login({ ...good, password: 'x\nhost=evil.example.com' });
    assert.deepEqual([r.ok, !r.ok && r.code], [false, 'invalid']);
    assert.equal(s.calls.length, 0);
  });

  it('every git call has a hard time limit, so a credential helper that stalls cannot hang the app', async () => {
    const s = spy();
    await createGitLogin({ run: s.run, verify: verifier(false, false) }).login(good);
    assert.ok(s.calls.length >= 3);
    for (const c of s.calls) assert.ok(typeof c.timeoutMs === 'number' && c.timeoutMs > 0 && c.timeoutMs <= 30_000, `${c.args.join(' ')} has a limit`);
  });

  it('git is run with prompts off and without JARVIS\'s own secrets', async () => {
    process.env['JARVIS_MASTER_KEY_HEX'] = 'deadbeef';
    try {
      const s = spy();
      await createGitLogin({ run: s.run, verify: verifier(false, true) }).login(good);
      for (const c of s.calls) {
        assert.equal(c.env?.['GIT_TERMINAL_PROMPT'], '0');
        assert.equal(c.env?.['GCM_INTERACTIVE'], 'never');
        assert.equal(c.env?.['JARVIS_MASTER_KEY_HEX'], undefined);
      }
    } finally {
      delete process.env['JARVIS_MASTER_KEY_HEX'];
    }
  });

  it('two sign-ins at once run one after the other, never interleaved', async () => {
    const order: string[] = [];
    const run: Exec = async (_c, args) => { order.push(`start ${args[0]}`); await new Promise((r) => setTimeout(r, 15)); order.push(`end ${args[0]}`); return { code: 0, stdout: 'manager', stderr: '', timedOut: false }; };
    const verify = async () => false;
    const g = createGitLogin({ run, verify });
    await Promise.all([g.login(good), g.login({ ...good, username: 'bob' })]);
    // Each sign-in is: config, approve, reject. A second one never starts before the first has ended.
    const firstEnd = order.lastIndexOf('end credential', 5);
    assert.deepEqual(order.slice(0, 6).map((x) => x.split(' ')[0]), ['start', 'end', 'start', 'end', 'start', 'end']);
    assert.ok(firstEnd >= 0);
    assert.equal(order.length, 12);
  });

  it('at most five attempts a minute, then it asks to wait; the count resets with time', async () => {
    let t = 1_000_000;
    const g = createGitLogin({ run: spy().run, verify: verifier(true, true, true, true, true, true, true), now: () => t });
    for (let i = 0; i < 5; i++) assert.equal((await g.login(good)).ok, true, `attempt ${i + 1}`);
    const sixth = await g.login(good);
    assert.deepEqual([sixth.ok, !sixth.ok && sixth.code], [false, 'rate_limited']);
    t += 61_000;
    assert.equal((await g.login(good)).ok, true);
  });
});

describe('with a real git credential helper', () => {
  it('the text JARVIS sends is understood by git: the login is saved for exactly that host and username, found again, and rejected again', async () => {
    const home = await mkdtemp(join(tmpdir(), 'jcred-'));
    await writeFile(join(home, '.gitconfig'), '[credential]\n\thelper = store\n');
    const env = { ...gitBaseEnv(), HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1' };
    const git = (input: string, ...args: string[]) => exec('git', args, { input, env, timeoutMs: 30_000 });
    const a = await git(approveText('git.example.com', 'alice', SECRET), 'credential', 'approve');
    assert.equal(a.code, 0, a.stderr);
    const found = await git('protocol=https\nhost=git.example.com\nusername=alice\n\n', 'credential', 'fill');
    assert.match(found.stdout, new RegExp(`password=${SECRET}`), 'a later git command finds the saved login, like in a terminal');
    const other = await git('protocol=https\nhost=other.example.com\nusername=alice\n\n', 'credential', 'fill');
    assert.ok(!other.stdout.includes(SECRET), 'a different host never gets it');
    const rej = await git(rejectText('git.example.com', 'alice'), 'credential', 'reject');
    assert.equal(rej.code, 0, rej.stderr);
    assert.ok(!(await readFile(join(home, '.git-credentials'), 'utf8').catch(() => '')).includes(SECRET), 'rejecting removed it');
  });
});

describe('signing in through the browser', () => {
  const link = { host: 'github.com', url: URL };
  const OTHER = 'https://gitlab.com/acme/private-repo';

  /** A git that records every call. `list` answers the helper's account list before and after the login; `login` is its exit. */
  function fake(o: { lists?: string[]; login?: { code: number; timedOut?: boolean; stderr?: string } } = {}) {
    const calls: Call[] = [];
    const lists = [...(o.lists ?? ['alice\n', 'alice\nbob\n'])];
    const run: Exec = async (cmd, args, opts) => {
      calls.push({ cmd, args, ...(opts?.env ? { env: opts.env } : {}), ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) });
      if (args[0] === 'config' && args[1] === '--get-all') return { code: 0, stdout: 'manager\n', stderr: '', timedOut: false };
      if (args[0] === 'credential-manager' && args[2] === 'list') return { code: 0, stdout: lists.length > 1 ? lists.shift()! : lists[0]!, stderr: '', timedOut: false };
      if (args[0] === 'credential-manager' && args[2] === 'login') return { code: o.login?.code ?? 0, stdout: '', stderr: o.login?.stderr ?? '', timedOut: o.login?.timedOut ?? false };
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    return { run, calls };
  }
  /** Which repository reads succeed: by the account named in the link ('' = no account named). */
  const readableBy = (...accounts: string[]) => async (url: string) => accounts.includes((/^https:\/\/([^@/]+)@/.exec(url) ?? [])[1] ?? '');

  it('only hosts whose helper can open a sign-in page are offered it', () => {
    assert.ok(browserSupported('github.com') && browserSupported(' GitLab.com '));
    assert.ok(!browserSupported('git.example.com') && !browserSupported(''));
  });

  it('on GitHub it asks the helper to add an account in the browser (even when one is already saved), with a long wait and no text prompt', async () => {
    const s = fake();
    // the repository can be read only once the browser login has happened (the helper then picks the new account)
    let loggedIn = false;
    const run: Exec = async (cmd, args, opts) => { if (args[2] === 'login') loggedIn = true; return s.run(cmd, args, opts); };
    const r = await createGitLogin({ run, verify: async () => loggedIn }).loginInBrowser(link);
    assert.deepEqual(r, { ok: true });
    const login = s.calls.find((c) => c.args[2] === 'login')!;
    assert.deepEqual(login.args, ['credential-manager', 'github', 'login', '--browser']);
    assert.equal(login.env?.GCM_INTERACTIVE, 'auto');
    assert.equal(login.env?.GIT_TERMINAL_PROMPT, '0', 'git itself still never waits at a text prompt');
    assert.ok((login.timeoutMs ?? 0) >= 120_000, 'time to finish signing in');
    assert.ok(!kinds(s.calls).some((k) => !!k?.startsWith('credential ')), 'no approve or reject: the helper keeps the login itself');
  });

  it('pins the account that can read the repository to its owner, so later git commands use it', async () => {
    const s = fake();
    let pinned = false;
    const run: Exec = async (cmd, args, opts) => {
      if (args[0] === 'config' && args[1] === '--global') pinned = true;
      return s.run(cmd, args, opts);
    };
    const verify = async (url: string) => (/^https:\/\/bob@/.test(url) ? true : pinned && !/@/.test(url));
    const r = await createGitLogin({ run, verify }).loginInBrowser(link);
    assert.deepEqual(r, { ok: true });
    const cfg = s.calls.find((c) => c.args[1] === '--global')!;
    assert.deepEqual(cfg.args, ['config', '--global', 'credential.https://github.com/acme.username', 'bob']);
  });

  it('says so when the account signed in cannot see the repository, and pins nothing', async () => {
    const s = fake();
    const r = await createGitLogin({ run: s.run, verify: readableBy() }).loginInBrowser(link);
    assert.deepEqual([r.ok, !r.ok && r.code, !r.ok && /can't see this repository/.test(r.message)], [false, 'browser_failed', true]);
    assert.ok(!s.calls.some((c) => c.args[1] === '--global'));
  });

  it('if git can already read the repository nothing is opened', async () => {
    const s = fake();
    assert.deepEqual(await createGitLogin({ run: s.run, verify: async () => true }).loginInBrowser(link), { ok: true, already: true });
    assert.ok(!s.calls.some((c) => c.args[2] === 'login'));
  });

  it('on other hosts it reads the repository so the helper can open its page', async () => {
    const s = fake();
    const r = await createGitLogin({ run: s.run, verify: verifier(false) }).loginInBrowser({ host: 'gitlab.com', url: OTHER });
    assert.deepEqual(r, { ok: true });
    const read = s.calls.find((c) => c.args[0] === 'ls-remote')!;
    assert.equal(read.env?.GCM_INTERACTIVE, 'auto');
    assert.ok(!s.calls.some((c) => c.args[0] === 'credential-manager'));
  });

  it('says plainly when the sign-in was not finished in time, did not work, needs the credential manager, or was cancelled', async () => {
    const late = await createGitLogin({ run: fake({ login: { code: 1, timedOut: true } }).run, verify: readableBy() }).loginInBrowser(link);
    assert.deepEqual([late.ok, !late.ok && late.code, !late.ok && /in time/.test(late.message)], [false, 'browser_failed', true]);
    const no = await createGitLogin({ run: fake({ login: { code: 1, stderr: 'boom' } }).run, verify: readableBy() }).loginInBrowser(link);
    assert.deepEqual([no.ok, !no.ok && no.code], [false, 'browser_failed']);
    const gone = await createGitLogin({ run: fake({ login: { code: 1, stderr: "git: 'credential-manager' is not a git command." } }).run, verify: readableBy() }).loginInBrowser(link);
    assert.ok(!gone.ok && /needs Git Credential Manager/.test(gone.message));
    const ac = new AbortController();
    ac.abort();
    const stopped = await createGitLogin({ run: fake().run, verify: readableBy() }).loginInBrowser(link, ac.signal);
    assert.deepEqual([stopped.ok, !stopped.ok && stopped.code], [false, 'cancelled']);
  });

  it('refuses an unsupported host, a link on another host and a missing helper', async () => {
    const g = createGitLogin({ run: fake().run, verify: readableBy() });
    for (const bad of [{ host: 'git.example.com', url: 'https://git.example.com/a/b' }, { host: 'github.com', url: 'https://gitlab.com/a/b' }, { host: 5, url: 6 }]) {
      const r = await g.loginInBrowser(bad);
      assert.deepEqual([r.ok, !r.ok && r.code], [false, 'invalid']);
    }
    const none = await createGitLogin({ run: spy({ helper: '' }).run, verify: readableBy() }).loginInBrowser(link);
    assert.deepEqual([none.ok, !none.ok && none.code], [false, 'no_helper']);
  });
});
