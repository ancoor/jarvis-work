/**
 * Connect a GitHub account by signing in through the browser, with the computer's own Git Credential Manager (no OAuth app of the owner's to set
 * up first). The manager opens GitHub's sign-in page and keeps the login in the computer's credential store; JARVIS then asks the manager for that
 * account's token, once, in memory, and the caller stores it encrypted like any other connection. The token is never logged, never returned to
 * the screen and never put in an argument or an environment variable.
 */
import { exec as realExec, gitBaseEnv, type Exec } from '@jarvis/dev-workforce';

export type GithubBrowserResult =
  | { ok: true; username: string; token: string }
  | { ok: false; code: 'no_manager' | 'cancelled' | 'timed_out' | 'failed' | 'no_token'; message: string };

const ACCOUNT_RE = /^[A-Za-z0-9_-]{1,100}$/;
const WAIT_MS = 180_000;
const lines = (s: string): string[] => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** The account the sign-in produced: a new one, else one not already connected in JARVIS, else the first. */
export function pickAccount(before: readonly string[], after: readonly string[], connected: readonly string[]): string | undefined {
  const has = (list: readonly string[], a: string): boolean => list.some((x) => x.toLowerCase() === a.toLowerCase());
  return after.find((a) => !has(before, a)) ?? after.find((a) => !has(connected, a)) ?? after[0];
}

/** The `password=` of what `git credential fill` printed. */
export function tokenFromFill(stdout: string): string {
  for (const l of lines(stdout)) if (l.startsWith('password=')) return l.slice('password='.length);
  return '';
}

export async function githubTokenViaGit(opts: { connected?: readonly string[]; run?: Exec; signal?: AbortSignal } = {}): Promise<GithubBrowserResult> {
  const run = opts.run ?? realExec;
  const sig = opts.signal ? { signal: opts.signal } : {};
  const quiet = gitBaseEnv();
  const listAccounts = async (): Promise<string[] | undefined> => {
    const r = await run('git', ['credential-manager', 'github', 'list'], { timeoutMs: 15_000, env: quiet }).catch(() => undefined);
    return r && r.code === 0 ? lines(r.stdout).filter((a) => ACCOUNT_RE.test(a)) : undefined;
  };
  const before = await listAccounts();
  if (!before) return { ok: false, code: 'no_manager', message: "Browser sign-in needs Git Credential Manager, which isn't set up on this computer. Use the device code instead." };
  if (opts.signal?.aborted) return { ok: false, code: 'cancelled', message: 'Sign-in cancelled.' };

  const login = await run('git', ['credential-manager', 'github', 'login', '--browser'], { timeoutMs: WAIT_MS, env: { ...quiet, GCM_INTERACTIVE: 'auto', GCM_GITHUB_AUTHMODES: 'browser' }, ...sig });
  if (opts.signal?.aborted) return { ok: false, code: 'cancelled', message: 'Sign-in cancelled.' };
  if (login.timedOut) return { ok: false, code: 'timed_out', message: "Sign-in to GitHub wasn't finished in time." };
  if (login.code !== 0) return { ok: false, code: 'failed', message: "Signing in to GitHub through the browser didn't work." };

  const after = (await listAccounts()) ?? [];
  const username = pickAccount(before, after, opts.connected ?? []);
  if (!username) return { ok: false, code: 'failed', message: "GitHub signed you in, but this computer's credential manager doesn't list the account." };

  // Never interactive here: this only reads what the sign-in just saved.
  const fill = await run('git', ['credential', 'fill'], { input: `protocol=https\nhost=github.com\nusername=${username}\n\n`, timeoutMs: 20_000, env: quiet }).catch(() => undefined);
  const token = fill && fill.code === 0 ? tokenFromFill(fill.stdout) : '';
  if (!token) return { ok: false, code: 'no_token', message: "Signed in, but JARVIS couldn't read the login back from this computer's credential manager." };
  return { ok: true, username, token };
}
