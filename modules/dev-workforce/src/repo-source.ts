/**
 * Where a repository comes from: a folder on this computer, or a link that JARVIS clones into its own folder. A link comes from the owner
 * (or from something they pasted), so it is checked hard before git ever sees it, and the branches git lists are read defensively.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path';

export type UrlCheck = { ok: true; url: string; host: string; owner: string; name: string } | { ok: false; reason: string };

const PRIVATE_V4 = /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** Only a plain https link to a public host is accepted. Everything git could treat specially (other protocols, options, credentials) is refused. */
export function validateRepoUrl(raw: string): UrlCheck {
  const text = raw.trim();
  if (!text) return { ok: false, reason: 'Paste the repository link.' };
  if (text.length > 300) return { ok: false, reason: 'That link is too long.' };
  if (text.startsWith('-')) return { ok: false, reason: 'Use an https link.' };
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return { ok: false, reason: 'That link has spaces or hidden characters in it.' };
  let u: URL;
  try { u = new URL(text); } catch { return { ok: false, reason: 'Use an https link.' }; }
  if (u.protocol !== 'https:') return { ok: false, reason: 'Use an https link.' };
  if (u.username || u.password) return { ok: false, reason: 'Leave passwords out of the link. Private repositories use your connected GitHub account.' };
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) return { ok: false, reason: 'Use a link to a public git host, such as github.com.' };
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[') || host.includes(':')) return { ok: false, reason: 'Use a host name, not an address.' };
  if (PRIVATE_V4.test(host)) return { ok: false, reason: 'Use a link to a public git host, such as github.com.' };
  if (u.search || u.hash) return { ok: false, reason: 'Use the plain repository link, without ? or # parts.' };
  const parts = u.pathname.replace(/\.git$/i, '').split('/').filter(Boolean);
  if (parts.length < 2) return { ok: false, reason: 'The link should look like https://github.com/owner/name.' };
  if (parts.some((p) => p === '.' || p === '..' || /[^A-Za-z0-9._~-]/.test(p))) return { ok: false, reason: 'That link has characters a repository name cannot have.' };
  const owner = parts[parts.length - 2]!;
  const name = parts[parts.length - 1]!;
  return { ok: true, url: `https://${host}/${parts.join('/')}`, host, owner, name };
}

/** The same repository however it was spelled, for telling whether it was added before. */
export const normalizeRepoUrl = (url: string): string => { const v = validateRepoUrl(url); return v.ok ? v.url.toLowerCase() : url.trim().toLowerCase(); };

/** A safe folder name for a clone: letters, digits, dot, dash and underscore only, never `.` or `..`. */
export function managedFolderName(owner: string, name: string): string {
  const clean = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  const base = `${clean(owner)}-${clean(name)}`.replace(/^-+|-+$/g, '').slice(0, 80);
  return base || 'repository';
}

/** The first free folder under `root`: `owner-name`, then `owner-name-2`, `-3`... */
export function allocateFolder(root: string, owner: string, name: string, taken: (path: string) => boolean): string {
  const base = managedFolderName(owner, name);
  for (let i = 1; i < 1000; i++) {
    const path = resolve(root, i === 1 ? base : `${base}-${i}`);
    if (!insideRoot(root, path)) throw new Error('That repository name cannot be used.');
    if (!taken(path)) return path;
  }
  throw new Error('Too many copies of this repository already exist.');
}

/** True when `path` is strictly inside `root` (never the root itself, never outside it). */
export function insideRoot(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..');
}

/** Branches kept from one repository. A repository with more than this still works: the default is always kept. */
export const MAX_BRANCHES = 5000;

export interface BranchInfo { branches: string[]; defaultBranch?: string }

/** `git ls-remote --symref <url> HEAD 'refs/heads/*'`: the default branch and every branch. An empty repository has no branches. */
export function parseLsRemote(stdout: string): BranchInfo {
  const branches: string[] = [];
  let defaultBranch: string | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    const sym = /^ref:\s+refs\/heads\/(\S+)\s+HEAD$/.exec(line);
    if (sym) { defaultBranch = sym[1]; continue; }
    const m = /^[0-9a-f]{7,64}\s+refs\/heads\/(\S+)$/.exec(line);
    if (m && m[1] !== undefined && !branches.includes(m[1])) branches.push(m[1]);
  }
  // Large repositories have hundreds of branches (705 seen): keep them all, and never lose the default to the cap.
  const kept = branches.slice(0, MAX_BRANCHES);
  if (defaultBranch && isSafeBranchName(defaultBranch) && !kept.includes(defaultBranch)) kept.push(defaultBranch);
  return { branches: kept, ...(defaultBranch ? { defaultBranch } : {}) };
}

/** `git branch -a --format=%(refname)` from a folder: local branches first, then remote-only ones (origin/ removed), no duplicates, no HEAD. */
export function parseBranchList(stdout: string): string[] {
  const local: string[] = [];
  const remote: string[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('refs/heads/')) local.push(line.slice('refs/heads/'.length));
    else if (line.startsWith('refs/remotes/origin/')) { const b = line.slice('refs/remotes/origin/'.length); if (b && b !== 'HEAD') remote.push(b); }
  }
  const all = [...local];
  for (const r of remote) if (!all.includes(r)) all.push(r);
  return all.filter(isSafeBranchName).slice(0, MAX_BRANCHES);
}

/** The names a team's main line usually has, most usual first. */
const MAIN_LINES = ['main', 'master', 'development', 'develop', 'dev'] as const;

/**
 * The branch to preselect. The repository's own default wins when it is a usual main line; an odd default (a feature or infra branch somebody
 * left as default, or the branch checked out in a folder) never wins over main, master or development; else the repository's default; else the first.
 */
export function pickDefaultBranch(branches: readonly string[], preferred?: string): string | undefined {
  if (preferred && (MAIN_LINES as readonly string[]).includes(preferred) && branches.includes(preferred)) return preferred;
  const usual = MAIN_LINES.find((b) => branches.includes(b));
  if (usual) return usual;
  if (preferred && branches.includes(preferred)) return preferred;
  return branches[0];
}

/** A branch name that is safe to pass to git as a plain name (no options, no odd characters). */
export const isSafeBranchName = (b: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(b) && !b.includes('..') && !b.endsWith('/') && !b.endsWith('.lock') && !b.includes('//');
