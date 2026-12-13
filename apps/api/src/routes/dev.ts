/** Development workforce endpoints (Module 09). Thin: worktrees, the agent, checks and reviews live in @jarvis/dev-workforce. */
import { aiFor } from '../ai-call.ts';
import { DevError } from '@jarvis/dev-workforce';
import { listGithubRepos } from '@jarvis/tool-gateway';
import { AttachmentError } from '@jarvis/tasks';
import { composeBrief, cleanBrief, MAX_RESTRUCTURE_CHARS, allocateFolder, insideRoot, isSafeBranchName, restructureMessages, validateRepoUrl, validateRestructured } from '@jarvis/dev-workforce';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename } from 'node:path';
import { RemoteError, cloneRepo, cloneUrl, detectGithubRemote, inspectFolder, inspectUrl, isGitRepo, remoteEnv } from '../dev-github.ts';
import { createBranchOwners } from '../branch-owners.ts';
import { createGitLogin } from '../git-login.ts';
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerDev(app: App, s: Services): void {
  const dev = () => {
    if (!s.dev) throw new HttpError(503, 'dev_unavailable', 'The development workforce needs the database.');
    return s.dev;
  };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof DevError) throw new HttpError(e.status, 'dev_error', e.message);
      throw e;
    }
  };

  const idList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 12) : []);
  const files = async (uid: string, ids: string[]) => {
    if (!s.attachments) throw new HttpError(503, 'attachments_unavailable', 'Screenshots need the database.');
    try { return await s.attachments.files(uid, ids); } catch (e) { throw new HttpError(e instanceof AttachmentError ? e.status : 400, 'attachment_error', e instanceof Error ? e.message : String(e)); }
  };
  const consume = async (uid: string, ids: string[]) => { if (ids.length) await s.attachments?.consumeStaged(uid, ids).catch(() => {}); };

  const registry = () => {
    if (!s.devRepos) throw new HttpError(503, 'dev_unavailable', 'Repositories are not available.');
    return s.devRepos;
  };
  /** A workspace id from the request: only a plain id is accepted. */
  const wsParam = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : undefined);
  app.get('/api/v1/dev/repos', async (ctx) => registry().list(wsParam(ctx.query.get('workspaceId'))));
  /** Whether builds use the token saver (RTK). */
  app.get('/api/v1/dev/rtk', async () => ({ enabled: !!s.rtk, ...(s.rtk ? { version: s.rtk.version } : {}) }));
  /** The repositories on a connected GitHub account that the owner can push to, marking the ones already added. */
  app.get('/api/v1/dev/github/repos', async (ctx) => {
    if (!s.signIn) throw new HttpError(503, 'dev_unavailable', 'GitHub needs the database.');
    const accountId = ctx.query.get('accountId') ?? '';
    try {
      const token = await s.signIn.githubToken(await ownerId(s), accountId);
      const added = new Set((await registry().list(wsParam(ctx.query.get('workspaceId')))).flatMap((r) => (r.github ? [`${r.github.owner}/${r.github.repo}`.toLowerCase()] : [])));
      return (await listGithubRepos(token)).map((r) => ({ ...r, added: added.has(r.fullName.toLowerCase()) }));
    } catch (e) {
      throw new HttpError(400, 'github_error', e instanceof Error ? e.message : String(e));
    }
  });

  /** Add a repository from a folder on this computer or from a link (cloned into JARVIS's own folder), with the branch work starts from. */
  const wsField = (b: Record<string, unknown>): { workspaceId?: string } => { const w = wsParam(b['workspaceId']); return w ? { workspaceId: w } : {}; };
  const addBySource = async (b: Record<string, unknown>, signal: AbortSignal) => {
    const checks = Array.isArray(b['checks']) ? b['checks'].filter((c): c is string => typeof c === 'string') : [];
    const wanted = typeof b['sourceBranch'] === 'string' ? b['sourceBranch'] : '';
    const named = String(b['name'] ?? '').trim();
    if (b['source'] === 'folder') {
      const path = tidyPath(String(b['path'] ?? ''));
      const info = await inspectFolder(path);
      const branch = wanted || info.defaultBranch;
      if (!branch || !isSafeBranchName(branch) || !info.branches.includes(branch)) throw new Error(`The branch "${wanted}" is not in this repository.`);
      const origin = await detectGithubRemote(path).catch(() => undefined);
      return registry().add({ name: named || basename(info.gitRoot ?? path), path, checks, source: 'folder', sourceBranch: branch, ...wsField(b), ...(origin ? { github: { ...origin } } : {}) });
    }
    const v = validateRepoUrl(String(b['url'] ?? ''));
    if (!v.ok) throw new Error(v.reason);
    if (!s.reposDir) throw new Error('This app has no folder to keep repositories in.');
    const accountId = typeof b['accountId'] === 'string' ? b['accountId'] : '';
    const token = await tokenFor(v.host, accountId);
    const remote = await inspectUrl(v.url, v.host, token);
    const branch = wanted || remote.defaultBranch;
    if (!branch || !isSafeBranchName(branch) || !remote.branches.includes(branch)) throw new Error(`The branch "${wanted}" is not in this repository.`);
    const folder = allocateFolder(s.reposDir, v.owner, v.name, existsSync);
    await cloneUrl(v.url, folder, s.reposDir, { host: v.host, ...(token ? { token } : {}), signal });
    try {
      const cloned = await inspectFolder(folder);
      if (!cloned.branches.includes(branch)) throw new Error(`The branch "${branch}" was not in the copy that was made.`);
      return await registry().add({
        name: named || v.name, path: folder, checks, source: 'url', url: v.url, sourceBranch: branch, ...wsField(b),
        ...(v.host === 'github.com' ? { github: { owner: v.owner, repo: v.name, ...(accountId && token ? { accountId } : {}), defaultBranch: remote.defaultBranch ?? branch } } : {}),
      });
    } catch (e) {
      if (insideRoot(s.reposDir, folder)) await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
      throw e;
    }
  };

  /**
   * Connect one repository. A local folder alone works. With `github` (an account and owner/repo) the repository is attached to that
   * GitHub account too: `clone: true` clones it into the folder (which must be new or empty); otherwise the folder must already be a clone of it.
   */
  app.post('/api/v1/dev/repos', async (ctx, res) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const path = String(b['path'] ?? '').trim();
    const gh = b['github'] && typeof b['github'] === 'object' ? (b['github'] as Record<string, unknown>) : undefined;
    if (b['source'] === 'folder' || b['source'] === 'url') {
      try {
        const entry = await addBySource(b, ctx.signal);
        res.status(201);
        return entry;
      } catch (e) { throw await bad(e); }
    }
    try {
      let github: { owner: string; repo: string; accountId?: string; defaultBranch?: string } | undefined;
      if (gh) {
        if (!s.signIn) throw new Error('GitHub needs the database.');
        const accountId = String(gh['accountId'] ?? '');
        const [owner, repo] = String(gh['fullName'] ?? '').split('/');
        if (!accountId || !owner || !repo) throw new Error('Choose a GitHub account and a repository.');
        const token = await s.signIn.githubToken(await ownerId(s), accountId);
        const known = (await listGithubRepos(token)).find((r) => r.fullName.toLowerCase() === `${owner}/${repo}`.toLowerCase());
        if (!known) throw new Error(`${owner}/${repo} is not a repository this GitHub account can push to.`);
        if (gh['clone'] === true) await cloneRepo(known.cloneUrl, path, token);
        else {
          if (!(await isGitRepo(path))) throw new Error('That folder is not a git repository. Pick "Clone it for me" to download it there.');
          const origin = await detectGithubRemote(path);
          if (!origin || `${origin.owner}/${origin.repo}`.toLowerCase() !== known.fullName.toLowerCase()) throw new Error(`That folder's origin is ${origin ? `${origin.owner}/${origin.repo}` : 'not a GitHub repository'}, not ${known.fullName}.`);
        }
        github = { owner: known.fullName.split('/')[0]!, repo: known.fullName.split('/')[1]!, accountId, defaultBranch: known.defaultBranch };
      } else if (path) {
        const origin = await detectGithubRemote(path).catch(() => undefined);
        if (origin) github = { ...origin };
      }
      const entry = await registry().add({ name: String(b['name'] ?? '').trim() || (github ? github.repo : ''), path, checks: Array.isArray(b['checks']) ? b['checks'].filter((c): c is string => typeof c === 'string') : [], ...wsField(b), ...(github ? { github } : {}) });
      res.status(201);
      return entry;
    } catch (e) {
      throw new HttpError(400, 'bad_request', e instanceof Error ? e.message : String(e));
    }
  });
  /** Move a repository to one workspace, or (workspaceId null) make it visible in every workspace. */
  app.post('/api/v1/dev/repos/:id/workspace', async (ctx) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const w = b['workspaceId'] === null ? null : wsParam(b['workspaceId']);
    if (w === undefined) throw new HttpError(400, 'bad_request', 'Choose a workspace.');
    try { return await registry().setWorkspace(ctx.params['id']!, w); } catch (e) { throw new HttpError(404, 'not_found', e instanceof Error ? e.message : String(e)); }
  });
  app.delete('/api/v1/dev/repos/:id', async (ctx) => { await registry().remove(ctx.params['id']!); });

  /** The token for a GitHub link, when the owner chose a connected account to use; otherwise public links only. */
  const tokenFor = async (host: string, accountId: string): Promise<string | undefined> => {
    if (host !== 'github.com' || !accountId || !s.signIn) return undefined;
    try { return await s.signIn.githubToken(await ownerId(s), accountId); } catch { return undefined; }
  };
  const gitLogin = createGitLogin();
  /** A failed request as an HTTP error. A login that is needed is its own kind, carrying the host and whether this computer can save one. */
  const bad = async (e: unknown): Promise<HttpError> => {
    if (e instanceof RemoteError && e.kind === 'needs_access' && e.host) return new HttpError(400, 'needs_access', e.message, { host: e.host, helper: await gitLogin.helperConfigured() });
    return new HttpError(400, 'bad_request', e instanceof Error ? e.message : String(e));
  };
  const tidyPath = (p: string): string => p.trim().replace(/^["']+|["']+$/g, '').trim();

  /**
   * Sign in to a git host the way a terminal does: the login goes to the computer's own credential helper, and later git commands (cloning,
   * fetching the source branch, pushing) find it there. Nothing is kept here, and nothing about the login is ever logged or returned.
   */
  app.post('/api/v1/dev/git-login', async (ctx) => {
    const r = await gitLogin.login((ctx.body ?? {}) as { host: unknown; username: unknown; password: unknown; url: unknown });
    if (r.ok) return r.already ? { ok: true, already: true } : { ok: true };
    throw new HttpError(r.code === 'rate_limited' ? 429 : 400, r.code, r.message);
  });

  /** Sign in through the browser, like a terminal: the credential helper opens the host's sign-in page and keeps the login. Waits for the owner to finish; dropping the request cancels. */
  app.post('/api/v1/dev/git-login/browser', async (ctx) => {
    const r = await gitLogin.loginInBrowser((ctx.body ?? {}) as { host: unknown; url: unknown }, ctx.signal);
    if (r.ok) return r.already ? { ok: true, already: true } : { ok: true };
    throw new HttpError(r.code === 'rate_limited' ? 429 : 400, r.code, r.message);
  });

  /** What is in a folder or behind a link: its branches and the default one. Reads only: nothing is cloned or saved. */
  app.get('/api/v1/dev/repos/inspect', async (ctx) => {
    const url = ctx.query.get('url');
    const path = ctx.query.get('path');
    try {
      if (url) {
        const v = validateRepoUrl(url);
        if (!v.ok) throw new Error(v.reason);
        const info = await inspectUrl(v.url, v.host, await tokenFor(v.host, ctx.query.get('accountId') ?? ''));
        return { ...info, url: v.url, name: v.name, owner: v.owner, host: v.host };
      }
      if (path) {
        const p = tidyPath(path);
        const info = await inspectFolder(p);
        return { ...info, name: basename(info.gitRoot ?? p) };
      }
      throw new Error('Give a folder or a repository link.');
    } catch (e) { throw await bad(e); }
  });

  /** Which of a repository's branches are the owner's: the newest commit on them is theirs. Slower than inspect, so asked for separately. Never fails: no answer means none known. */
  const owners = createBranchOwners();
  app.get('/api/v1/dev/repos/mine', async (ctx) => {
    const url = ctx.query.get('url');
    const path = ctx.query.get('path');
    if (url) {
      const v = validateRepoUrl(url);
      if (!v.ok) return { mine: [] };
      return { mine: await owners.atLink(v.url, remoteEnv(v.host, await tokenFor(v.host, ctx.query.get('accountId') ?? '').catch(() => undefined)), ctx.signal) };
    }
    if (path) return { mine: await owners.inFolder(tidyPath(path)) };
    return { mine: [] };
  });

  /** The branches of an added repository, and whether the one work starts from still exists. */
  app.get('/api/v1/dev/repos/:id/branches', async (ctx) => {
    const r = await registry().get(ctx.params['id']!);
    if (!r) throw new HttpError(404, 'not_found', 'That repository is not in your list any more.');
    try {
      const info = await inspectFolder(r.path);
      return { branches: info.branches, mine: await owners.inFolder(r.path), ...(info.defaultBranch ? { defaultBranch: info.defaultBranch } : {}), ...(r.sourceBranch ? { sourceBranch: r.sourceBranch, missing: !info.branches.includes(r.sourceBranch) } : {}) };
    } catch (e) { throw await bad(e); }
  });

  app.post('/api/v1/dev/repos/:id/source-branch', async (ctx) => {
    const r = await registry().get(ctx.params['id']!);
    if (!r) throw new HttpError(404, 'not_found', 'That repository is not in your list any more.');
    const branch = String(((ctx.body ?? {}) as Record<string, unknown>)['branch'] ?? '');
    try {
      const info = await inspectFolder(r.path);
      if (!isSafeBranchName(branch) || !info.branches.includes(branch)) throw new Error(`The branch "${branch}" is not in this repository.`);
      return await registry().setSourceBranch(r.id, branch);
    } catch (e) { throw await bad(e); }
  });

  /**
   * Rewrites the owner's brief into the brief headings with a model, like a senior prompt engineer. It goes through the router like every
   * other model call (mode, budget and privacy rules apply, no model means no answer), and only a checked result is returned: the owner's
   * own text is never touched on this side.
   */
  app.post('/api/v1/dev/brief/restructure', async (ctx) => {
    const text = String(((ctx.body ?? {}) as Record<string, unknown>)['text'] ?? '').replace(/\r\n/g, '\n').trim();
    if (text.length < 20) throw new HttpError(400, 'bad_request', 'Write a few lines first, then restructure.');
    if (text.length > MAX_RESTRUCTURE_CHARS) throw new HttpError(400, 'bad_request', `That brief is too long to restructure (the limit is ${MAX_RESTRUCTURE_CHARS} characters).`);
    const userId = await ownerId(s);
    const workspace = (await s.store.workspaces(userId))[0];
    if (!workspace) throw new HttpError(409, 'setup_required', 'Create a workspace first.');
    const { system, user } = restructureMessages(text);
    const r = await aiFor(s).generateFor('tasks', { userId, workspaceId: workspace.id }, { system, messages: [{ role: 'user', content: user }], maxOutputTokens: 2000 });
    if (r.kind !== 'ok') throw new HttpError(503, 'no_model', 'No AI model is available for this right now. Check Providers, then try again. Your text is unchanged.');
    const checked = validateRestructured(text, r.response.text);
    if (!checked.ok) throw new HttpError(422, 'unusable', `${checked.reason} Your text is unchanged; try again.`);
    return { text: checked.text };
  });

  /** The exact text the coding agent will get for a brief, so the screen can show it before anything is sent. */
  app.post('/api/v1/dev/brief/preview', async (ctx) => {
    try {
      return { text: composeBrief(cleanBrief(((ctx.body ?? {}) as Record<string, unknown>)['brief'])) };
    } catch (e) {
      throw new HttpError(400, 'bad_request', e instanceof Error ? e.message : String(e));
    }
  });

  app.get('/api/v1/dev/tasks', async () => guard(async () => dev().list(await ownerId(s))));
  app.post('/api/v1/dev/tasks', async (ctx, res) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof b[k] === 'string' ? (b[k] as string) : '');
    let repoPath = str('repoPath');
    let sourceBranch: string | undefined;
    let preferRemote = false;
    let checks = Array.isArray(b['checks']) ? b['checks'].filter((c): c is string => typeof c === 'string') : [];
    if (str('repoId')) {
      const r = await registry().get(str('repoId'));
      if (!r) throw new HttpError(404, 'not_found', 'That repository is not in your list any more.');
      repoPath = r.path;
      sourceBranch = r.sourceBranch;
      preferRemote = r.source === 'url';
      if (checks.length === 0) checks = r.checks;
    }
    const uid = await ownerId(s);
    const ids = idList(b['attachmentIds']);
    const t = await guard(async () => dev().create(uid, {
      repoPath, ...(sourceBranch ? { sourceBranch, preferRemote } : {}), title: str('title'), checks, grill: b['grill'] === true,
      ...(b['brief'] ? { brief: b['brief'] as never } : { instructions: str('instructions') }),
      ...(ids.length ? { attachments: await files(uid, ids) } : {}),
    }));
    await consume(uid, ids);
    res.status(202);
    return t;
  });
  app.get('/api/v1/dev/tasks/:id', async (ctx) => guard(async () => dev().get(await ownerId(s), ctx.params['id']!)));
  app.get('/api/v1/dev/tasks/:id/diff', async (ctx) => guard(async () => dev().diff(await ownerId(s), ctx.params['id']!)));
  /** Talk to a task: a follow-up for its agent, in the same worktree. An empty message asks it to fix what JARVIS found. */
  app.post('/api/v1/dev/tasks/:id/message', async (ctx, res) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const uid = await ownerId(s);
    const ids = idList(b['attachmentIds']);
    const t = await guard(async () => dev().followUp(uid, ctx.params['id']!, String(b['text'] ?? ''), {
      ...(ids.length ? { attachments: await files(uid, ids) } : {}),
      ...(b['brief'] ? { brief: b['brief'] as never, said: String(b['text'] ?? '').trim() || 'Updated the brief.' } : {}),
    }));
    await consume(uid, ids);
    res.status(202);
    return t;
  });
  app.post('/api/v1/dev/tasks/:id/cancel', async (ctx) => guard(async () => { await dev().cancel(await ownerId(s), ctx.params['id']!); return { ok: true }; }));
  app.post('/api/v1/dev/tasks/:id/discard', async (ctx) => guard(async () => { await dev().discard(await ownerId(s), ctx.params['id']!); return { ok: true }; }));
  /** Outward-facing: pushes the branch and opens a pull request. The screen asks for confirmation first. */
  app.post('/api/v1/dev/tasks/:id/pull-request', async (ctx) => guard(async () => dev().openPullRequest(await ownerId(s), ctx.params['id']!)));
}
