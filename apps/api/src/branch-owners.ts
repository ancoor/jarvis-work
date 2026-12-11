/**
 * Which branches are yours. Git does not record who created a branch, so "yours" means: the newest commit on the branch was written by you
 * (your git email or name, or your GitHub no-reply address). Read from the branch tips only: for a folder, from its own refs; for a link, from
 * a throw-away empty repository that fetches one commit per branch with no file contents. Any trouble gives "no branches known as yours": the
 * list then simply offers the default branch and search.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec as realExec, gitBaseEnv, isSafeBranchName, type Exec } from '@jarvis/dev-workforce';

export interface Identity { emails: string[]; names: string[]; accounts: string[] }
export interface Tip { branch: string; email: string; name: string }

const clean = (s: string): string => s.trim().toLowerCase();

/** Is this email mine: listed, or a GitHub no-reply address (`123+me@users.noreply.github.com` or `me@users.noreply.github.com`) of one of my accounts. */
export function emailIsMine(email: string, id: Identity): boolean {
  const e = clean(email.replace(/^<|>$/g, ''));
  if (!e) return false;
  if (id.emails.some((m) => clean(m) === e)) return true;
  const m = /^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/.exec(e);
  return !!m && id.accounts.some((a) => clean(a) === m[1]);
}

/** `for-each-ref --format=%(refname)<TAB>%(authoremail)<TAB>%(authorname)`: one tip per branch; origin's copy of a branch is used when there is no local one. */
export function parseTips(stdout: string, remotePrefix: string): Tip[] {
  const local = new Map<string, Tip>();
  const remote = new Map<string, Tip>();
  for (const raw of stdout.split(/\r?\n/)) {
    const [ref = '', email = '', name = ''] = raw.split('\t');
    const tip = { email: email.replace(/^<|>$/g, ''), name };
    if (ref.startsWith('refs/heads/')) { const b = ref.slice('refs/heads/'.length); if (isSafeBranchName(b)) local.set(b, { branch: b, ...tip }); }
    else if (ref.startsWith(remotePrefix)) { const b = ref.slice(remotePrefix.length); if (b !== 'HEAD' && isSafeBranchName(b)) remote.set(b, { branch: b, ...tip }); }
  }
  for (const [b, t] of remote) if (!local.has(b)) local.set(b, t);
  return [...local.values()];
}

export function mineFrom(tips: readonly Tip[], id: Identity): string[] {
  const names = id.names.map(clean).filter(Boolean);
  return tips.filter((t) => emailIsMine(t.email, id) || (!!t.name && names.includes(clean(t.name)))).map((t) => t.branch).slice(0, 5000);
}

const FORMAT = '--format=%(refname)%09%(authoremail)%09%(authorname)';

export function createBranchOwners(run: Exec = realExec) {
  const lines = (s: string): string[] => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  /** Who "me" is for git here: the configured email and name (of the folder, else the computer), plus my GitHub accounts known to the credential helper. */
  async function identity(cwd?: string): Promise<Identity> {
    const env = gitBaseEnv();
    const at = cwd ? { cwd } : {};
    const [e, n, a] = await Promise.all([
      run('git', ['config', '--get-all', 'user.email'], { timeoutMs: 8_000, env, ...at }).catch(() => undefined),
      run('git', ['config', '--get', 'user.name'], { timeoutMs: 8_000, env, ...at }).catch(() => undefined),
      run('git', ['credential-manager', 'github', 'list'], { timeoutMs: 8_000, env }).catch(() => undefined),
    ]);
    return {
      emails: e?.code === 0 ? lines(e.stdout) : [],
      names: n?.code === 0 ? lines(n.stdout) : [],
      accounts: a?.code === 0 ? lines(a.stdout).filter((x) => /^[A-Za-z0-9_-]{1,100}$/.test(x)) : [],
    };
  }

  /** A folder on this computer. */
  async function inFolder(path: string): Promise<string[]> {
    try {
      const [id, refs] = await Promise.all([identity(path), run('git', ['for-each-ref', FORMAT, 'refs/heads', 'refs/remotes/origin'], { cwd: path, timeoutMs: 15_000, env: gitBaseEnv() })]);
      if (refs.code !== 0) return [];
      return mineFrom(parseTips(refs.stdout, 'refs/remotes/origin/'), id);
    } catch { return []; }
  }

  /** A repository behind a link: one commit per branch is fetched into an empty temporary repository (no files), then removed. */
  async function atLink(url: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string[]> {
    let dir = '';
    try {
      dir = await mkdtemp(join(tmpdir(), 'jarvis-tips-'));
      const opt = signal ? { signal } : {};
      const init = await run('git', ['init', '--bare', '-q', dir], { timeoutMs: 15_000, env: gitBaseEnv(), ...opt });
      if (init.code !== 0) return [];
      const [id, fetched] = await Promise.all([
        identity(),
        run('git', ['-C', dir, 'fetch', '-q', '--depth=1', '--filter=blob:none', '--no-tags', '--no-write-fetch-head', '--', url, '+refs/heads/*:refs/remotes/o/*'], { timeoutMs: 60_000, env, ...opt }),
      ]);
      if (fetched.code !== 0 || fetched.timedOut) return [];
      const refs = await run('git', ['-C', dir, 'for-each-ref', FORMAT, 'refs/remotes/o'], { timeoutMs: 15_000, env: gitBaseEnv(), ...opt });
      return refs.code === 0 ? mineFrom(parseTips(refs.stdout, 'refs/remotes/o/'), id) : [];
    } catch { return []; } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  return { inFolder, atLink };
}
