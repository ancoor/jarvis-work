/** The real-machine side of the manager: nvidia-smi, child processes, a pid file. Thin on purpose. */
import { execFile, spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { GpuInfo } from './vram.ts';
import type { ManagerDeps, ServerProcess } from './manager.ts';

const run = promisify(execFile);

/** Total and free GPU memory from nvidia-smi, or undefined without an NVIDIA GPU. */
export async function nvidiaSmiProbe(): Promise<GpuInfo | undefined> {
  try {
    const { stdout } = await run('nvidia-smi', ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'], { timeout: 5000, windowsHide: true });
    const [total, free] = stdout.trim().split(/\r?\n/)[0]!.split(',').map((x) => Number(x.trim()));
    return Number.isFinite(total) && Number.isFinite(free) ? { totalMiB: total!, freeMiB: free! } : undefined;
  } catch {
    return undefined;
  }
}

export function spawnServer(exe: string, args: string[], env?: Record<string, string>): ServerProcess {
  const child = spawn(exe, args, { stdio: 'ignore', windowsHide: true, ...(env ? { env: { ...process.env, ...env } } : {}) });
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
    child.once('error', () => resolve(null));
  });
  return { pid: child.pid ?? 0, kill: () => { child.kill(); }, exited };
}

async function isLlamaServer(pid: number): Promise<boolean> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true });
      return /llama-server/i.test(stdout);
    }
    const { stdout } = await run('ps', ['-p', String(pid), '-o', 'comm=']);
    return /llama-server/.test(stdout);
  } catch {
    return false;
  }
}

/** Pid-file bookkeeping so a server left by a crashed run is stopped, and only ever a llama-server. */
export function pidFileHooks(path: string): Pick<ManagerDeps, 'killStale' | 'record'> {
  return {
    killStale: async () => {
      try {
        const pid = Number((await readFile(path, 'utf8')).trim());
        if (pid > 0 && (await isLlamaServer(pid))) process.kill(pid);
      } catch { /* no stale server */ }
      await rm(path, { force: true });
    },
    record: async (pid) => {
      if (pid) await writeFile(path, String(pid));
      else await rm(path, { force: true });
    },
  };
}

export const httpHealthy = (f: typeof fetch = fetch) => async (baseUrl: string): Promise<boolean> => {
  try {
    return (await f(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
};
