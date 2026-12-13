/** Design preview of the startup screen, driven by the real useBoot hook against a fake shell. Never part of the shipped app. */
import { bootSplash } from './App.tsx';
import { Splash } from './components/Splash.tsx';
import { useState } from 'react';
import { useBoot, type BootDeps, type BootStatus } from './boot.ts';
import type { Api } from './api.ts';

const fakeApi = { health: async () => ({ ok: true, version: 'preview', setup: true }) } as unknown as Api;
const never = (signal: AbortSignal) => new Promise<Api>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

declare global { interface Window { __bootRetries?: number } }

/** `run` walks docker, database, engine, ready on a fast clock so a whole boot can be watched; the rest hold one state. */
function fakeShell(stage: string): BootDeps {
  const t0 = Date.now();
  let retried = false;
  const st = (stage: BootStatus['stage'], ms: number, failed: BootStatus['failed'] = null): BootStatus => ({ stage, stageElapsedMs: ms, running: !failed, failed });
  const fixedNow = () => t0;
  const base = { retry: async () => { window.__bootRetries = (window.__bootRetries ?? 0) + 1; retried = true; }, connect: never, now: fixedNow };
  switch (stage) {
    case 'database': return { ...base, status: async () => st('database', 3_000) };
    case 'engine': return { ...base, status: async () => st('engine', 2_000) };
    case 'slow': return { ...base, status: async () => st('docker', 100_000) };
    case 'ready': return { ...base, status: async () => st('engine', 1_000), connect: async () => fakeApi };
    // A failure arrives after one normal poll, so the bar has already moved (as it would after minutes of waiting).
    case 'failed-docker': return { ...base, status: async () => (retried ? st('docker', 0) : Date.now() - t0 < 300 ? st('docker', 150_000) : st('docker', 180_000, { stage: 'docker', kind: 'dockerTimeout', detail: "Docker Desktop didn't become ready in 3 minutes." })) };
    case 'failed-engine': return { ...base, status: async () => (retried ? st('engine', 0) : Date.now() - t0 < 300 ? st('engine', 4_000) : st('engine', 4_000, { stage: 'engine', kind: 'engineExited', detail: 'the engine exited (code Some(1))' })) };
    case 'run': {
      const elapsed = () => Date.now() - t0;
      return {
        status: async () => { const e = elapsed(); return e < 3_000 ? st('docker', e) : e < 5_000 ? st('database', e - 3_000) : st('engine', e - 5_000); },
        retry: base.retry,
        connect: (signal) => new Promise<Api>((resolve, reject) => { signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); setTimeout(() => resolve(fakeApi), Math.max(0, 7_000 - elapsed())); }),
        now: () => Date.now(),
      };
    }
    case 'checking': return { ...base, status: async () => st('checking', 300) };
    default: return { ...base, status: async () => st('docker', 5_000) };
  }
}

function Boot({ stage }: { stage: string }) {
  const [shell] = useState(() => fakeShell(stage));
  const { view, retry } = useBoot(shell);
  return <Splash view={bootSplash(view)} onRetry={retry} />;
}

export function SplashPreview({ stage }: { stage: string }) {
  if (stage === 'connect') return <Splash view={{ kind: 'connect' }} />;
  if (stage === 'connect-failed') return <Splash view={{ kind: 'connect', failed: 'Cannot reach JARVIS on your computer. Check that it is on and that Tailscale is connected on this phone.' }} onRetry={() => { window.__bootRetries = (window.__bootRetries ?? 0) + 1; }} />;
  return <Boot stage={stage} />;
}
