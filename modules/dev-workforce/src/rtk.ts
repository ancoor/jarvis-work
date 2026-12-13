/**
 * RTK ("Rust Token Killer") is a command-line proxy that shortens what a command prints before an AI reads it (a test run, a git diff, a
 * package install), so a build spends fewer tokens. JARVIS uses it for every build when it is installed, through Claude Code's own
 * pre-command hook, and says how much it saved. When RTK is not installed nothing changes.
 *
 * The hook rewrites a command (`git status` becomes `rtk git status`), and Claude Code checks its permission rules against the REWRITTEN
 * command. So the agent's allow list gets the `rtk` form of exactly the commands it may already run, and nothing wider: `rtk git push` or
 * `rtk rm` are still not allowed, because only the listed forms are.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec as realExec, type Exec } from './exec.ts';

export interface Rtk { path: string; version: string }
export interface RtkTotals { commands: number; input: number; output: number; saved: number }

/** The `rtk` forms of the commands the agent may already run (see ALLOWED_TOOLS). Rewrites exist for these and no others. */
export const RTK_ALLOWED_TOOLS = [
  'Bash(rtk git status:*)', 'Bash(rtk git diff:*)', 'Bash(rtk git log:*)', 'Bash(rtk git show:*)',
  'Bash(rtk pnpm:*)', 'Bash(rtk npm:*)', 'Bash(rtk tsc:*)',
];

/** A deny rule for the plain command does not match its rtk form, so every denied command is denied in its rtk form too. */
export const RTK_DENIED_TOOLS = (denied: readonly string[]): string[] => denied.filter((d) => d.startsWith('Bash(')).map((d) => d.replace('Bash(', 'Bash(rtk '));

/** Finds RTK on this machine; undefined when it is not installed or does not answer. */
export async function findRtk(run: Exec = realExec, platform: string = process.platform): Promise<Rtk | undefined> {
  try {
    const where = await run(platform === 'win32' ? 'where' : 'which', ['rtk'], { timeoutMs: 5000 });
    const path = where.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (where.code !== 0 || !path) return undefined;
    const v = await run(path, ['--version'], { timeoutMs: 5000 });
    const version = /\d+\.\d+(\.\d+)?/.exec(v.stdout)?.[0];
    return v.code === 0 && version ? { path, version } : undefined;
  } catch {
    return undefined;
  }
}

/** The Claude Code settings (as JSON text for --settings) that route every shell command through RTK's hook. */
export function rtkSettings(rtk: Pick<Rtk, 'path'>): string {
  // `|| true`: the hook can only ever help. If it fails, the command runs as the agent wrote it.
  const command = `"${rtk.path.replace(/\\/g, '/')}" hook claude || true`;
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } });
}

/** The settings written to a file once (a path survives the Windows command line better than JSON in an argument). */
export function rtkSettingsFile(rtk: Pick<Rtk, 'path'>): string {
  const dir = join(tmpdir(), 'jarvis');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'rtk-settings.json');
  writeFileSync(file, rtkSettings(rtk));
  return file;
}

/** What RTK has saved so far, all builds and all time: the difference between two readings is what one run saved. */
export async function readTotals(rtk: Pick<Rtk, 'path'>, run: Exec = realExec): Promise<RtkTotals | undefined> {
  try {
    const r = await run(rtk.path, ['gain', '-f', 'json'], { timeoutMs: 8000 });
    if (r.code !== 0) return undefined;
    const s = (JSON.parse(r.stdout) as { summary?: Record<string, unknown> }).summary;
    if (!s) return undefined;
    const n = (k: string): number => (typeof s[k] === 'number' && Number.isFinite(s[k]) ? (s[k] as number) : 0);
    return { commands: n('total_commands'), input: n('total_input'), output: n('total_output'), saved: n('total_saved') };
  } catch {
    return undefined;
  }
}

/** What one run saved, from a reading before and after it. Never negative (a reset in between counts as nothing). */
export function savedBetween(before: RtkTotals | undefined, after: RtkTotals | undefined): RtkTotals | undefined {
  if (!before || !after) return undefined;
  const d = (a: number, b: number): number => Math.max(0, b - a);
  return { commands: d(before.commands, after.commands), input: d(before.input, after.input), output: d(before.output, after.output), saved: d(before.saved, after.saved) };
}

export function addTotals(a: RtkTotals | undefined, b: RtkTotals | undefined): RtkTotals | undefined {
  if (!a) return b;
  if (!b) return a;
  return { commands: a.commands + b.commands, input: a.input + b.input, output: a.output + b.output, saved: a.saved + b.saved };
}

/** "Saved about 12k tokens across 9 commands", or undefined when nothing was saved. */
export function savingsText(t: RtkTotals | undefined): string | undefined {
  if (!t || t.saved <= 0) return undefined;
  const tokens = t.saved >= 1000 ? `${Math.round(t.saved / 100) / 10}k` : String(t.saved);
  return `Saved about ${tokens} tokens across ${t.commands} command${t.commands === 1 ? '' : 's'}`;
}
