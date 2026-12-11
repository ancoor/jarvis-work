/**
 * Git helpers for adding repositories: find a folder's GitHub remote, read a folder's or a link's branches, and clone a link into a folder
 * JARVIS owns. A link is untrusted input: it is validated before it gets here, git is told to speak only https and never to prompt, and a
 * token (for github.com only) travels in the environment, never in a command line or a stored address.
 */
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { exec, gitBaseEnv, insideRoot, minimalEnv, parseBranchList, parseLsRemote, pickDefaultBranch } from '@jarvis/dev-workforce';
import { gitAuthEnv, parseGithubRemote } from '@jarvis/tool-gateway';

/** owner/repo of the folder's `origin`, if it is a GitHub repository. */
export async function detectGithubRemote(path: string): Promise<{ owner: string; repo: string } | undefined> {
  const r = await exec('git', ['remote', 'get-url', 'origin'], { cwd: path, timeoutMs: 15_000 });
  return r.code === 0 ? parseGithubRemote(r.stdout.trim()) : undefined;
}

/** True when `path` is the top of a git repository. */
export async function isGitRepo(path: string): Promise<boolean> {
  const r = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: path, timeoutMs: 15_000 });
  return r.code === 0;
}

/** Clone into a folder that does not exist yet or is empty, using the owner's GitHub credentials (kept out of the command line). */
export async function cloneRepo(cloneUrl: string, folder: string, token: string): Promise<void> {
  let existing: string[] = [];
  try {
    existing = await readdir(folder);
  } catch {
    existing = [];
    await mkdir(folder, { recursive: true });
  }
  if (existing.length > 0) throw new Error('That folder is not empty. Choose a new folder to clone into, or pick "I already have it" to link an existing clone.');
  const r = await exec('git', ['clone', cloneUrl, folder], { timeoutMs: 900_000, env: { ...minimalEnv(), ...gitAuthEnv(token) } });
  if (r.code !== 0) throw new Error(`git clone failed: ${redact(r.stderr || r.stdout).trim().slice(0, 300) || `exit ${r.code}`}`);
}

const redact = (s: string): string => s.replace(/AUTHORIZATION: basic \S+/gi, '[hidden]');

export interface Inspected { kind: 'folder' | 'url'; branches: string[]; defaultBranch?: string; gitRoot?: string }

/** A folder on this computer: it must exist and be a git repository with at least one commit. Its branches, and its current branch as the default. */
export async function inspectFolder(path: string): Promise<Inspected> {
  let st;
  try { st = await stat(path); } catch { throw new Error("We can't find that folder."); }
  if (!st.isDirectory()) throw new Error("That is a file, not a folder.");
  const top = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: path, timeoutMs: 15_000 });
  if (top.code !== 0) throw new Error("This folder isn't a git repository yet. Run git init and make a first commit, then add it again, or paste a repository link instead.");
  const head = await exec('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: path, timeoutMs: 15_000 });
  if (head.code !== 0) throw new Error('That repository has no commits yet. Make a first commit, then add it again.');
  const list = await exec('git', ['branch', '-a', '--format=%(refname)'], { cwd: path, timeoutMs: 15_000 });
  const branches = parseBranchList(list.stdout);
  // The branch checked out right now is NOT the default (it is usually whatever the owner is working on): use the remote's own default if known.
  const origin = await exec('git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd: path, timeoutMs: 15_000 });
  const remoteDefault = origin.code === 0 ? origin.stdout.trim().replace(/^origin\//, '') : '';
  const defaultBranch = pickDefaultBranch(branches, remoteDefault || undefined);
  return { kind: 'folder', branches, ...(defaultBranch ? { defaultBranch } : {}), gitRoot: top.stdout.trim() };
}

/** What git needs to talk to a remote safely: https only, no prompts, no hidden redirects; the token only for github.com. */
export function remoteEnv(host: string, token?: string): NodeJS.ProcessEnv {
  const cfg: [string, string][] = [['http.followRedirects', 'initial']];
  if (token && host === 'github.com') cfg.push(['http.https://github.com/.extraheader', gitAuthEnv(token)['GIT_CONFIG_VALUE_0']!]);
  const env: NodeJS.ProcessEnv = { ...gitBaseEnv(), GIT_ALLOW_PROTOCOL: 'https', GIT_CONFIG_COUNT: String(cfg.length) };
  cfg.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}

/** A remote that could not be read, with what kind of trouble it was: a login is needed, it could not be reached, or something else. */
export class RemoteError extends Error {
  readonly kind: 'needs_access' | 'unreachable' | 'other';
  /** The host that was being read, so a screen can ask for a login for exactly that host. */
  readonly host: string | undefined;
  constructor(kind: 'needs_access' | 'unreachable' | 'other', message: string, host?: string) {
    super(message);
    this.name = 'RemoteError';
    this.kind = kind;
    this.host = host;
  }
}

/** Which kind of trouble git's complaint is. */
export function classifyRemoteError(stderr: string): 'needs_access' | 'unreachable' | 'other' {
  const s = redact(stderr);
  if (/could not read Username|could not read Password|terminal prompts disabled|Authentication failed|HTTP 40[13]|returned error: 40[13]|Repository not found|not found|Invalid username or password|Permission denied/i.test(s)) return 'needs_access';
  if (/Could not resolve host|unable to access|timed out|Connection (refused|reset)|SSL|schannel/i.test(s)) return 'unreachable';
  return 'other';
}

/** git's complaint about a remote, as advice. Anything unrecognised is shown as git wrote it, on one line, with any token hidden. */
export function explainRemoteError(stderr: string): string {
  const s = redact(stderr);
  if (/could not read Username|terminal prompts disabled|Authentication failed|HTTP 40[13]|The requested URL returned error: 40[13]|Repository not found|not found/i.test(s)) return 'This repository needs access. Connect GitHub in Connections, or use a public link.';
  if (/Could not resolve host|unable to access|timed out|Connection (refused|reset)|SSL|schannel/i.test(s)) return "We couldn't reach that repository. Check the link and your connection.";
  return s.split('\n').find((l) => l.trim())?.trim().slice(0, 240) || "We couldn't read that repository.";
}

/** A link: its branches and default, read from the remote without cloning anything. */
export async function inspectUrl(url: string, host: string, token?: string): Promise<Inspected> {
  const r = await exec('git', ['ls-remote', '--symref', '--', url, 'HEAD', 'refs/heads/*'], { timeoutMs: 20_000, env: remoteEnv(host, token) });
  if (r.timedOut) throw new RemoteError('unreachable', "We couldn't reach that repository. Check the link and your connection.", host);
  if (r.code !== 0) throw new RemoteError(classifyRemoteError(r.stderr || r.stdout), explainRemoteError(r.stderr || r.stdout), host);
  const info = parseLsRemote(r.stdout);
  if (info.branches.length === 0) throw new Error('That repository has no commits yet.');
  const defaultBranch = pickDefaultBranch(info.branches, info.defaultBranch);
  return { kind: 'url', branches: info.branches, ...(defaultBranch ? { defaultBranch } : {}) };
}

/**
 * Clone a link into `folder`, which must be inside JARVIS's own repositories folder. The folder is created here, so on a failure or a
 * cancel only that folder (never anything that already existed) is removed.
 */
export async function cloneUrl(url: string, folder: string, root: string, o: { host: string; token?: string; signal?: AbortSignal }): Promise<void> {
  if (!insideRoot(root, folder)) throw new Error('That repository cannot be stored there.');
  await mkdir(root, { recursive: true });
  await mkdir(folder); // not recursive: if it exists, something else owns it and we stop
  try {
    const r = await exec('git', ['clone', '--filter=blob:none', '--', url, folder], { timeoutMs: 900_000, env: remoteEnv(o.host, o.token), ...(o.signal ? { signal: o.signal } : {}) });
    if (o.signal?.aborted) throw new Error('Cancelled.');
    if (r.timedOut) throw new RemoteError('unreachable', 'Copying the repository took too long and was stopped.', o.host);
    if (r.code !== 0) throw new RemoteError(classifyRemoteError(r.stderr || r.stdout), explainRemoteError(r.stderr || r.stdout), o.host);
  } catch (e) {
    if (insideRoot(root, folder)) await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    throw e;
  }
}
