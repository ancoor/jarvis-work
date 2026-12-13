/**
 * Signing in to a git host, the way a terminal does it: the login goes to the computer's own git credential helper (Git Credential Manager on
 * Windows, the keychain on macOS, libsecret on Linux), which is where a terminal login would have put it. JARVIS keeps nothing: later git
 * commands, in the background, find the login in the helper exactly as they do in a terminal.
 *
 * Care taken with the secret: it travels only on the standard input of `git credential approve`, never in an argument or an environment
 * variable; the text sent is built from a checked host and checked fields (a line break in a password could otherwise add `host=` lines);
 * every git call has a hard time limit; nothing that is returned or thrown contains it; and a login is only removed again if it was the one
 * just added and did not work.
 */
import { exec as realExec, gitBaseEnv, validateRepoUrl, type Exec } from '@jarvis/dev-workforce';
import { remoteEnv } from './dev-github.ts';

export interface LoginInput { host: unknown; username: unknown; password: unknown; url: unknown }

export type Checked = { ok: true; host: string; username: string; password: string; url: string } | { ok: false; message: string };

const BAD_CHARS = /[\r\n\0]/;
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;

/** Only a plain public host name, a username and a password with no line breaks, and a link on that same host. */
export function checkLogin(i: LoginInput): Checked {
  const host = typeof i.host === 'string' ? i.host.trim().toLowerCase() : '';
  const username = typeof i.username === 'string' ? i.username : '';
  const password = typeof i.password === 'string' ? i.password : '';
  const url = typeof i.url === 'string' ? i.url : '';
  if (!HOST_RE.test(host)) return { ok: false, message: 'That is not a host name.' };
  const probe = validateRepoUrl(`https://${host}/owner/name`);
  if (!probe.ok || probe.host !== host) return { ok: false, message: 'Use the name of a public git host, such as github.com.' };
  if (!username.trim() || username.length > 200 || BAD_CHARS.test(username)) return { ok: false, message: 'Enter your username.' };
  if (!password || password.length > 2000 || BAD_CHARS.test(password)) return { ok: false, message: 'Enter your token or password, on one line.' };
  const link = validateRepoUrl(url);
  if (!link.ok || link.host !== host) return { ok: false, message: 'The repository link must be on the same host you are signing in to.' };
  return { ok: true, host, username: username.trim(), password, url: link.url };
}

/** What `git credential approve` reads: built only from checked values. */
export const approveText = (host: string, username: string, password: string): string => `protocol=https\nhost=${host}\nusername=${username}\npassword=${password}\n\n`;
/** What `git credential reject` reads: exactly this host and this username, so no other account's saved login can match. */
export const rejectText = (host: string, username: string): string => `protocol=https\nhost=${host}\nusername=${username}\n\n`;

/** Hosts whose credential helper (Git Credential Manager) can sign in through the browser. Others would only open a plain password box. */
export const BROWSER_HOSTS: readonly string[] = ['github.com', 'gitlab.com', 'bitbucket.org', 'dev.azure.com'];
export const browserSupported = (host: string): boolean => BROWSER_HOSTS.includes(host.trim().toLowerCase());

/** How long the owner has to finish signing in on the host's page. */
const BROWSER_WAIT_MS = 180_000;

export type LoginResult =
  | { ok: true; already?: boolean }
  | { ok: false; code: 'invalid' | 'no_helper' | 'login_rejected' | 'rate_limited' | 'browser_failed' | 'cancelled'; message: string };

export interface LoginDeps {
  run?: Exec;
  /** Can the repository be read with whatever git has saved right now? Injected so tests need no network. */
  verify?: (url: string, host: string) => Promise<boolean>;
  now?: () => number;
  /** At most this many sign-in attempts per minute, in all. */
  perMinute?: number;
}

export function createGitLogin(deps: LoginDeps = {}) {
  const run = deps.run ?? realExec;
  const now = deps.now ?? Date.now;
  const limit = deps.perMinute ?? 5;
  const stamps: number[] = [];
  let chain: Promise<unknown> = Promise.resolve();

  const verify = deps.verify ?? (async (url: string, host: string): Promise<boolean> => {
    const r = await run('git', ['ls-remote', '--symref', '--', url, 'HEAD'], { timeoutMs: 20_000, env: remoteEnv(host) });
    return r.code === 0 && !r.timedOut;
  });

  /** Does this computer have a credential helper? Without one a login cannot be saved. */
  async function helperConfigured(): Promise<boolean> {
    try {
      const r = await run('git', ['config', '--get-all', 'credential.helper'], { timeoutMs: 8_000, env: gitBaseEnv() });
      return r.code === 0 && r.stdout.trim().length > 0;
    } catch {
      return false;
    }
  }

  async function attempt(c: Extract<Checked, { ok: true }>): Promise<LoginResult> {
    const t = now();
    while (stamps.length && t - stamps[0]! > 60_000) stamps.shift();
    if (stamps.length >= limit) return { ok: false, code: 'rate_limited', message: 'Too many sign-in attempts. Wait a minute and try again.' };
    stamps.push(t);
    if (!(await helperConfigured())) return { ok: false, code: 'no_helper', message: "This computer can't save a git login yet: no git credential helper is set up." };
    // If whatever git already has works, there is nothing to sign in to, and nothing of the owner's is touched.
    if (await verify(c.url, c.host)) return { ok: true, already: true };
    const env = gitBaseEnv();
    try {
      await run('git', ['credential', 'approve'], { input: approveText(c.host, c.username, c.password), timeoutMs: 20_000, env });
    } catch {
      return { ok: false, code: 'login_rejected', message: `${c.host} didn't accept that login.` };
    }
    // "Saved" is not "works": read the repository with it.
    if (await verify(c.url, c.host)) return { ok: true };
    await run('git', ['credential', 'reject'], { input: rejectText(c.host, c.username), timeoutMs: 20_000, env }).catch(() => undefined);
    return { ok: false, code: 'login_rejected', message: `${c.host} didn't accept that login.` };
  }

  /** One sign-in at a time, so two cannot interleave their saving and removing. */
  function login(input: LoginInput): Promise<LoginResult> {
    const c = checkLogin(input);
    if (!c.ok) return Promise.resolve({ ok: false, code: 'invalid', message: c.message });
    const next = chain.then(() => attempt(c), () => attempt(c));
    chain = next.catch(() => undefined);
    return next.catch(() => ({ ok: false as const, code: 'login_rejected' as const, message: `${c.host} didn't accept that login.` }));
  }

  /**
   * Sign in through the browser, exactly as a terminal-savvy owner would: the credential helper is asked to add an account by opening the
   * host's own sign-in page. Nothing secret passes through JARVIS: the helper receives the login from the host and keeps it. Git Credential
   * Manager reuses a saved account without ever opening a page, so on GitHub the "add an account" command is run explicitly; afterwards each
   * saved account is tried on this repository and the one that can read it is pinned to this owner (so later git commands pick it).
   * Reading the repository is the proof it worked. Cancelling (the request being dropped) stops git.
   */
  const ACCOUNT_RE = /^[A-Za-z0-9_-]{1,100}$/;
  const OWNER_RE = /^[A-Za-z0-9_.-]{1,100}$/;

  async function accounts(env: NodeJS.ProcessEnv): Promise<string[]> {
    const r = await run('git', ['credential-manager', 'github', 'list'], { timeoutMs: 15_000, env }).catch(() => undefined);
    if (!r || r.code !== 0) return [];
    return r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => ACCOUNT_RE.test(l));
  }

  async function attemptBrowser(host: string, url: string, signal?: AbortSignal): Promise<LoginResult> {
    const t = now();
    while (stamps.length && t - stamps[0]! > 60_000) stamps.shift();
    if (stamps.length >= limit) return { ok: false, code: 'rate_limited', message: 'Too many sign-in attempts. Wait a minute and try again.' };
    stamps.push(t);
    if (signal?.aborted) return { ok: false, code: 'cancelled', message: 'Sign-in cancelled.' };
    if (!(await helperConfigured())) return { ok: false, code: 'no_helper', message: "This computer can't save a git login yet: no git credential helper is set up." };
    if (await verify(url, host)) return { ok: true, already: true };
    const cancelled = (): LoginResult => ({ ok: false, code: 'cancelled', message: 'Sign-in cancelled.' });
    const env = { ...remoteEnv(host), GCM_INTERACTIVE: 'auto', ...(host === 'github.com' ? { GCM_GITHUB_AUTHMODES: 'browser' } : {}) };

    if (host !== 'github.com') {
      // Other hosts: reading the repository lets the helper open the page when it has no login for it.
      const r = await run('git', ['ls-remote', '--symref', '--', url, 'HEAD'], { timeoutMs: BROWSER_WAIT_MS, env, ...(signal ? { signal } : {}) });
      if (r.code === 0 && !r.timedOut) return { ok: true };
      if (signal?.aborted) return cancelled();
      if (r.timedOut) return { ok: false, code: 'browser_failed', message: `Sign-in to ${host} wasn't finished in time. Try again.` };
      return { ok: false, code: 'browser_failed', message: `Signing in to ${host} through the browser didn't work.` };
    }

    const before = await accounts(env);
    const r = await run('git', ['credential-manager', 'github', 'login', '--browser'], { timeoutMs: BROWSER_WAIT_MS, env, ...(signal ? { signal } : {}) });
    if (signal?.aborted) return cancelled();
    if (r.timedOut) return { ok: false, code: 'browser_failed', message: `Sign-in to ${host} wasn't finished in time. Try again.` };
    if (r.code !== 0) {
      const text = `${r.stderr}${r.stdout}`;
      if (/not a git command|is not recognized|ENOENT/i.test(text)) return { ok: false, code: 'browser_failed', message: "Browser sign-in needs Git Credential Manager, which isn't set up here. Use a username and token instead." };
      return { ok: false, code: 'browser_failed', message: `Signing in to ${host} through the browser didn't work.` };
    }
    // The helper may have just chosen the new account; if not, try each saved account on this repository.
    if (await verify(url, host)) return { ok: true };
    const owner = (/^https:\/\/github\.com\/([^/]+)\//.exec(url) ?? [])[1] ?? '';
    const after = await accounts(env);
    const order = [...after.filter((a) => !before.includes(a)), ...after.filter((a) => before.includes(a))];
    if (OWNER_RE.test(owner)) {
      for (const account of order) {
        if (signal?.aborted) return cancelled();
        if (!(await verify(url.replace('https://github.com/', `https://${account}@github.com/`), host))) continue;
        // This account can read it: pin it for this owner, as the helper's own documentation advises, so later git commands use it.
        await run('git', ['config', '--global', `credential.https://github.com/${owner}.username`, account], { timeoutMs: 10_000, env: gitBaseEnv() }).catch(() => undefined);
        if (await verify(url, host)) return { ok: true };
      }
    }
    return { ok: false, code: 'browser_failed', message: `Signed in, but that ${host} account can't see this repository. Sign in with the account that owns it, or use a token.` };
  }

  function loginInBrowser(input: { host: unknown; url: unknown }, signal?: AbortSignal): Promise<LoginResult> {
    const host = typeof input.host === 'string' ? input.host.trim().toLowerCase() : '';
    const link = validateRepoUrl(typeof input.url === 'string' ? input.url : '');
    if (!browserSupported(host)) return Promise.resolve({ ok: false, code: 'invalid', message: 'Browser sign-in is not available for that host.' });
    if (!link.ok || link.host !== host) return Promise.resolve({ ok: false, code: 'invalid', message: 'The repository link must be on the same host you are signing in to.' });
    const next = chain.then(() => attemptBrowser(host, link.url, signal), () => attemptBrowser(host, link.url, signal));
    chain = next.catch(() => undefined);
    return next.catch(() => ({ ok: false as const, code: 'browser_failed' as const, message: `Signing in to ${host} through the browser didn't work.` }));
  }

  return { login, loginInBrowser, helperConfigured };
}
