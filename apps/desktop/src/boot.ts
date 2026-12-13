/** Drives the startup screen: polls the shell's boot_status, waits for the API once the shell reaches the engine, and offers Retry. The shell owns every timeout; nothing here gives up because it is slow. */
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Api } from './api.ts';
import { bootProgress, type BootStage, type FailKindName } from './boot-progress.ts';

export interface BootStatus {
  stage: BootStage;
  stageElapsedMs: number;
  running: boolean;
  failed: { stage: BootStage; kind: FailKindName; detail: string } | null;
}

export type BootView =
  | { kind: 'booting'; stage: BootStage; stageElapsedMs: number; pct: number }
  | { kind: 'failed'; stage: BootStage; failKind: FailKindName; detail: string; pct: number }
  | { kind: 'ready'; api: Api; needsSetup: boolean; pct: 100 };

export interface BootDeps {
  status(): Promise<BootStatus>;
  retry(): Promise<void>;
  /** Resolves once the API answers /health; rejects only when aborted or broken. */
  connect(signal: AbortSignal): Promise<Api>;
  now(): number;
}

export const realDeps: BootDeps = {
  status: () => invoke<BootStatus>('boot_status'),
  retry: () => invoke<void>('retry_boot'),
  connect: (signal) => Api.connect({ timeoutMs: Infinity, signal }),
  now: () => Date.now(),
};

/** Consecutive failed boot_status calls (about 2.5 s at the default rate) that mean the shell itself is gone. */
export const MAX_STATUS_FAILURES = 5;

export interface BootMonitor {
  get(): BootView;
  subscribe(fn: () => void): () => void;
  start(): void;
  stop(): void;
  retry(): void;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createBootMonitor(deps: BootDeps, opts: { pollMs?: number; tickMs?: number } = {}): BootMonitor {
  const pollMs = opts.pollMs ?? 500;
  const tickMs = opts.tickMs ?? 250;
  let view: BootView = { kind: 'booting', stage: 'checking', stageElapsedMs: 0, pct: 0 };
  let polledAt = deps.now();
  let ctl = new AbortController();
  let connecting = false;
  let inFlight = false;
  let rejects = 0;
  let poller: ReturnType<typeof setInterval> | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let stopped = true;
  const subs = new Set<() => void>();
  const set = (v: BootView) => { view = v; subs.forEach((f) => f()); };
  const stopPolling = () => { if (poller) clearInterval(poller); poller = undefined; };
  /** The shown value never goes backwards. */
  const best = (stage: BootStage, ms: number) => Math.max(view.pct, bootProgress(stage, ms));

  const fail = (stage: BootStage, failKind: FailKindName, detail: string) => {
    ctl.abort();
    connecting = false;
    stopPolling();
    set({ kind: 'failed', stage, failKind, detail, pct: view.pct });
  };

  const watch = () => {
    connecting = true;
    const signal = ctl.signal;
    deps.connect(signal).then(async (api) => {
      if (signal.aborted || stopped) return;
      const h = await api.health();
      if (signal.aborted || stopped) return;
      connecting = false;
      stopPolling();
      if (ticker) clearInterval(ticker);
      ticker = undefined;
      set({ kind: 'ready', api, needsSetup: !h.setup, pct: 100 });
    }).catch((e: unknown) => {
      if (signal.aborted || stopped) return;
      fail('engine', 'internal', message(e));
    });
  };

  const poll = async () => {
    if (inFlight || view.kind !== 'booting') return;
    inFlight = true;
    try {
      const st = await deps.status();
      if (stopped || view.kind !== 'booting') return;
      rejects = 0;
      // `failed` while the shell still says running is the instant before its thread ends: wait for the next poll.
      if (st.failed && !st.running) { fail(st.failed.stage, st.failed.kind, st.failed.detail); return; }
      if (st.failed) return;
      polledAt = deps.now();
      set({ kind: 'booting', stage: st.stage, stageElapsedMs: st.stageElapsedMs, pct: best(st.stage, st.stageElapsedMs) });
      if (st.stage === 'engine' && !connecting) watch();
    } catch (e) {
      if (stopped || view.kind !== 'booting') return;
      rejects += 1;
      if (rejects >= MAX_STATUS_FAILURES) fail(view.stage, 'internal', message(e));
    } finally {
      inFlight = false;
    }
  };

  /** Between polls the elapsed time advances locally so the bar creeps smoothly. */
  const tick = () => {
    if (view.kind !== 'booting') return;
    const now = deps.now();
    const ms = view.stageElapsedMs + (now - polledAt);
    polledAt = now;
    set({ ...view, stageElapsedMs: ms, pct: best(view.stage, ms) });
  };

  const run = () => {
    stopPolling();
    poller = setInterval(() => void poll(), pollMs);
    void poll();
  };

  return {
    get: () => view,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    start() {
      stopped = false;
      // A monitor stopped and started again (React StrictMode does this in development) needs a fresh signal: the old one is spent.
      if (ctl.signal.aborted) { ctl = new AbortController(); connecting = false; }
      polledAt = deps.now();
      ticker = setInterval(tick, tickMs);
      run();
    },
    stop() {
      stopped = true;
      ctl.abort();
      stopPolling();
      if (ticker) clearInterval(ticker);
      ticker = undefined;
    },
    retry() {
      if (view.kind !== 'failed' || stopped) return;
      const stage = view.stage;
      ctl = new AbortController();
      connecting = false;
      rejects = 0;
      polledAt = deps.now();
      set({ kind: 'booting', stage, stageElapsedMs: 0, pct: view.pct });
      deps.retry().then(() => { if (!stopped) run(); }).catch((e: unknown) => {
        if (!stopped) fail(stage, 'internal', message(e));
      });
    },
  };
}

/** The startup state for the desktop app. */
export function useBoot(deps: BootDeps = realDeps): { view: BootView; retry: () => void } {
  const ref = useRef<BootMonitor | null>(null);
  const [view, setView] = useState<BootView>({ kind: 'booting', stage: 'checking', stageElapsedMs: 0, pct: 0 });
  useEffect(() => {
    const m = createBootMonitor(deps);
    ref.current = m;
    const off = m.subscribe(() => setView(m.get()));
    m.start();
    return () => { off(); m.stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { view, retry: () => ref.current?.retry() };
}
