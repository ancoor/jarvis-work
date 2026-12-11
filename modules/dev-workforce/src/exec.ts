/** Running a program and capturing what it prints, with a time limit and an output cap. Injected everywhere so tests need no real processes. */
import { spawn } from 'node:child_process';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  input?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Run through the system shell. Only for commands the owner typed (e.g. `pnpm test`), never for anything an agent produced. */
  shell?: boolean;
  signal?: AbortSignal;
}

export type Exec = (cmd: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

const CAP = 400_000;

export const exec: Exec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, shell: opts.shell ?? false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => {
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
      else child.kill('SIGKILL');
    };
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs) : undefined;
    const onAbort = () => kill();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d: Buffer) => { if (stdout.length < CAP) stdout += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { if (stderr.length < CAP) stderr += d.toString('utf8'); });
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ code: null, stdout, stderr: `${stderr}${e.message}`, timedOut }); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, timedOut });
    });
  });

/** Environment for a child that must not see JARVIS's own secrets: only what a toolchain needs to run. */
export function minimalEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'LANG', 'COREPACK_HOME', 'NODE_OPTIONS', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN'];
  const out: NodeJS.ProcessEnv = {};
  for (const k of keep) if (source[k] !== undefined) out[k] = source[k];
  return out;
}

/**
 * The environment for every git command JARVIS runs against a remote: only what git needs (so none of JARVIS's own secrets reach it), with
 * prompts off. Git still reads the owner's own git configuration and so uses their credential helper, exactly like a terminal does, but it
 * can never stop and wait for typing, or open a window, in the background.
 */
export function gitBaseEnv(extra: NodeJS.ProcessEnv = {}, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...minimalEnv(source), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '', ...extra };
}
