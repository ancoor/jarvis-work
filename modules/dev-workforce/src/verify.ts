/**
 * Independent verification (spec Module 09): after the agent finishes, JARVIS itself runs the install,
 * type check, lint and tests in the worktree. The agent's claim that tests passed is never evidence.
 * Commands come from the owner (or from the repository's own package.json), never from the agent.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { minimalEnv, type Exec } from './exec.ts';

export interface CheckResult {
  command: string;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  /** The end of the output: where a failure message is. */
  tail: string;
}

export async function runCommand(worktree: string, command: string, x: Exec, timeoutMs: number): Promise<CheckResult> {
  const r = await x(command, [], { cwd: worktree, shell: true, timeoutMs, env: minimalEnv() });
  const text = `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`.trim();
  return { command, passed: r.code === 0 && !r.timedOut, exitCode: r.code, timedOut: r.timedOut, tail: text.slice(-1500) };
}

export async function runChecks(worktree: string, commands: string[], x: Exec, timeoutMs = 600_000): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const c of commands) out.push(await runCommand(worktree, c, x, timeoutMs));
  return out;
}

export const allPassed = (rs: readonly CheckResult[]): boolean => rs.length > 0 && rs.every((r) => r.passed);

async function scripts(worktree: string): Promise<Record<string, string>> {
  try {
    return ((JSON.parse(await readFile(join(worktree, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts) ?? {};
  } catch {
    return {};
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

/** A fresh worktree has no installed packages. */
export async function defaultSetup(worktree: string): Promise<string[]> {
  if (await exists(join(worktree, 'pnpm-lock.yaml'))) return ['pnpm install --frozen-lockfile --prefer-offline'];
  if (await exists(join(worktree, 'package-lock.json'))) return ['npm ci --prefer-offline'];
  return [];
}

/** The repository's own type check, lint and test scripts, in that order. */
export async function defaultChecks(worktree: string): Promise<string[]> {
  const s = await scripts(worktree);
  const runner = (await exists(join(worktree, 'pnpm-lock.yaml'))) ? 'pnpm' : 'npm run';
  return ['typecheck', 'lint', 'test'].filter((k) => s[k]).map((k) => (runner === 'pnpm' ? `pnpm ${k}` : `npm run ${k}`));
}
