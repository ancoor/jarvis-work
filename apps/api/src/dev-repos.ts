/** The repositories the owner has told JARVIS about, so a task only needs a pick from a list. Kept in a small file in the data folder. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { normalizeRepoUrl } from '@jarvis/dev-workforce';

export interface DevRepoEntry {
  id: string;
  name: string;
  path: string;
  /** Check commands to run for tasks in this repo (empty means the repository's own typecheck, lint and test scripts). */
  checks: string[];
  /** Its GitHub home, when it has one. `accountId` is the connected GitHub account to use; without it the first connected one is used. */
  github?: { owner: string; repo: string; accountId?: string; defaultBranch?: string };
  /** How it was added: a folder on this computer, or a link JARVIS cloned into its own folder. Entries from before this field are folders. */
  source?: 'folder' | 'url';
  /** The link a cloned repository came from. */
  url?: string;
  /** The branch work is cut from: each task's working branch and worktree start here. Entries from before this field use the current branch, as before. */
  sourceBranch?: string;
  /** The workspace this repository belongs to. Entries from before workspaces were tracked have none and show in every workspace until moved. */
  workspaceId?: string;
}

/** Is this repository visible in that workspace? With no workspace asked for, everything is. */
export const visibleIn = (r: DevRepoEntry, workspaceId?: string): boolean => !workspaceId || !r.workspaceId || r.workspaceId === workspaceId;

export class DevRepoRegistry {
  readonly #file: string;
  #queue: Promise<unknown> = Promise.resolve();
  constructor(dataDir: string) {
    this.#file = join(dataDir, 'dev-repos.json');
  }

  /** All repositories, or only those visible in one workspace (its own, and the older ones that belong to none). */
  async list(workspaceId?: string): Promise<DevRepoEntry[]> {
    let all: DevRepoEntry[];
    try {
      const j = JSON.parse(await readFile(this.#file, 'utf8')) as DevRepoEntry[];
      all = Array.isArray(j) ? j.filter((r) => r && typeof r.id === 'string' && typeof r.path === 'string') : [];
    } catch {
      all = [];
    }
    return workspaceId ? all.filter((r) => visibleIn(r, workspaceId)) : all;
  }

  async get(id: string): Promise<DevRepoEntry | undefined> {
    return (await this.list()).find((r) => r.id === id);
  }

  /** Changes are applied one at a time, so two quick adds can never overwrite each other. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async add(input: { name: string; path: string; checks?: string[]; github?: DevRepoEntry['github']; source?: 'folder' | 'url'; url?: string; sourceBranch?: string; workspaceId?: string }): Promise<DevRepoEntry> {
    const name = input.name.trim();
    const path = input.path.trim();
    const checks = (input.checks ?? []).map((c) => c.trim()).filter(Boolean);
    if (name.length < 1 || name.length > 60) throw new Error('Give the repository a short name.');
    if (!path || path.length > 500) throw new Error('Give the repository folder.');
    if (checks.length > 6 || checks.some((c) => c.length > 200)) throw new Error('Use at most 6 check commands of up to 200 characters.');
    return this.#serial(async () => {
      const all = await this.list();
      // Duplicates are judged inside the workspace: the same repository may be added to two workspaces.
      const here = all.filter((r) => visibleIn(r, input.workspaceId));
      if (here.some((r) => r.path.toLowerCase() === path.toLowerCase())) throw new Error('That folder is already added.');
      if (input.url && here.some((r) => r.url && normalizeRepoUrl(r.url) === normalizeRepoUrl(input.url!))) throw new Error('That repository is already added.');
      const entry: DevRepoEntry = {
        id: randomUUID(), name, path, checks, ...(input.github ? { github: input.github } : {}),
        ...(input.source ? { source: input.source } : {}), ...(input.url ? { url: input.url } : {}), ...(input.sourceBranch ? { sourceBranch: input.sourceBranch } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      };
      await this.#save([...all, entry]);
      return entry;
    });
  }

  /** Where this repository's work starts from, changed later (for example when the old branch no longer exists). */
  async setSourceBranch(id: string, branch: string): Promise<DevRepoEntry> {
    return this.#serial(async () => {
      const all = await this.list();
      const at = all.findIndex((r) => r.id === id);
      if (at < 0) throw new Error('That repository is not in your list any more.');
      const entry = { ...all[at]!, sourceBranch: branch };
      all[at] = entry;
      await this.#save(all);
      return entry;
    });
  }

  /** Move a repository to one workspace, or (null) make it visible in all of them. */
  async setWorkspace(id: string, workspaceId: string | null): Promise<DevRepoEntry> {
    return this.#serial(async () => {
      const all = await this.list();
      const at = all.findIndex((r) => r.id === id);
      if (at < 0) throw new Error('That repository is not in your list any more.');
      const { workspaceId: _old, ...rest } = all[at]!;
      const entry: DevRepoEntry = workspaceId ? { ...rest, workspaceId } : rest;
      all[at] = entry;
      await this.#save(all);
      return entry;
    });
  }

  async remove(id: string): Promise<void> {
    await this.#serial(async () => this.#save((await this.list()).filter((r) => r.id !== id)));
  }

  /** Written to a temporary file and renamed, so a crash half way never leaves a broken list. */
  async #save(all: DevRepoEntry[]): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true });
    const tmp = `${this.#file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(all, null, 2));
    await rename(tmp, this.#file);
  }
}
