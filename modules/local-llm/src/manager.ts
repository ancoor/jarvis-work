/**
 * Runs ONE llama.cpp server at a time and keeps it inside a GPU memory budget.
 *
 *  - One model at a time: switching stops the old server first and asks Ollama to drop
 *    anything it holds, so two engines never share a small GPU.
 *  - Planned: layers and context are chosen from the model's real shape and the memory
 *    that is free right now (vram.ts).
 *  - Measured: after loading we read the GPU again. If real use went past the budget the
 *    server is stopped and restarted with a smaller plan, and if it still does not fit
 *    the load fails rather than running over.
 *  - Idle: the server is stopped after a quiet period, giving the memory back.
 * Everything that touches the machine is injected, so the rules are tested without a GPU.
 */
import { planModel, vramBudgetBytes } from './vram.ts';
import type { BudgetOptions, GpuInfo, ModelShape, Plan } from './vram.ts';

export interface ServerProcess {
  pid: number;
  kill(): void;
  /** Resolves with the exit code when the process ends. */
  exited: Promise<number | null>;
}

export interface ManagerDeps {
  /** Path to llama-server. */
  exe: string;
  port: number;
  /** undefined means no NVIDIA GPU: the model runs on the CPU. */
  gpu: () => Promise<GpuInfo | undefined>;
  shapeOf: (modelPath: string) => Promise<ModelShape>;
  spawn: (exe: string, args: string[], env?: Record<string, string>) => ServerProcess;
  /** True once the server answers /health. */
  healthy: (baseUrl: string) => Promise<boolean>;
  /** Drop other engines' models first (Ollama). */
  unloadOthers?: () => Promise<unknown>;
  /** Stop a server left behind by an earlier run. */
  killStale?: () => Promise<void>;
  record?: (pid: number | undefined) => Promise<void>;
  budget?: BudgetOptions;
  wantCtx?: number;
  /** Run on the CPU only (an embedding model): no GPU planning, never uses GPU memory. */
  cpuOnly?: boolean;
  /** Extra llama-server flags, e.g. --embedding. */
  extraArgs?: string[];
  idleMs?: number;
  startTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface LoadedModel {
  id: string;
  baseUrl: string;
  plan: Plan;
  /** What the GPU actually grew by after loading. */
  measuredMiB: number;
}

export class LocalLlmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalLlmError';
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class LocalLlmManager {
  readonly #d: ManagerDeps;
  #current: { model: LoadedModel; proc: ServerProcess } | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  #idle: ReturnType<typeof setTimeout> | undefined;
  #cleaned = false;

  constructor(deps: ManagerDeps) {
    this.#d = deps;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.#d.port}`;
  }

  status(): { running: boolean; model?: LoadedModel } {
    return this.#current ? { running: true, model: this.#current.model } : { running: false };
  }

  /** Make sure `id` is the one running model. Calls are queued, so two can never load at once. */
  ensure(id: string, modelPath: string): Promise<LoadedModel> {
    const run = this.#queue.then(() => this.#ensure(id, modelPath));
    this.#queue = run.catch(() => {});
    return run;
  }

  /** Note activity so the idle timer restarts. */
  touch(): void {
    if (!this.#current || !this.#d.idleMs) return;
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => void this.stop(), this.#d.idleMs);
    this.#idle.unref?.();
  }

  /** Synchronous kill for process exit handlers: never leave a server behind. */
  killNow(): void {
    clearTimeout(this.#idle);
    this.#current?.proc.kill();
    this.#current = undefined;
  }

  stop(): Promise<void> {
    const run = this.#queue.then(() => this.#stop());
    this.#queue = run.catch(() => {});
    return run;
  }

  async #stop(): Promise<void> {
    clearTimeout(this.#idle);
    const cur = this.#current;
    this.#current = undefined;
    if (!cur) return;
    cur.proc.kill();
    await Promise.race([cur.proc.exited, sleep(5000)]);
    await this.#d.record?.(undefined);
    this.#d.log?.(`local-llm stopped ${cur.model.id}`);
  }

  async #ensure(id: string, modelPath: string): Promise<LoadedModel> {
    if (this.#current?.model.id === id && (await this.#d.healthy(this.baseUrl))) {
      this.touch();
      return this.#current.model;
    }
    await this.#stop();
    if (!this.#cleaned) {
      this.#cleaned = true;
      await this.#d.killStale?.();
    }
    await this.#d.unloadOthers?.();

    if (this.#d.cpuOnly) return this.#startCpuOnly(id, modelPath);

    const shape = await this.#d.shapeOf(modelPath);
    const before = await this.#d.gpu();
    let budget = before ? vramBudgetBytes(before, this.#d.budget) : 0;
    const MiB = 1024 * 1024;

    for (let attempt = 0; attempt < 4; attempt++) {
      const plan = planModel({ shape, budgetBytes: budget, ...(this.#d.wantCtx ? { wantCtx: this.#d.wantCtx } : {}) });
      this.#d.log?.(`local-llm ${id}: ${plan.gpuLayers} GPU layers, context ${plan.ctx}, predicted ${plan.predictedMiB} MiB of ${plan.budgetMiB} MiB`);
      const proc = this.#d.spawn(this.#d.exe, this.#args(modelPath, plan));
      await this.#d.record?.(proc.pid);
      const up = await this.#waitUntilUp(proc);
      if (up) {
        const after = await this.#d.gpu();
        const measuredMiB = before && after ? Math.max(0, before.freeMiB - after.freeMiB) : 0;
        const overBy = measuredMiB - Math.floor(budget / MiB);
        if (!before || overBy <= 0) {
          const model: LoadedModel = { id, baseUrl: this.baseUrl, plan, measuredMiB };
          this.#current = { model, proc };
          this.touch();
          return model;
        }
        // Real use went past the budget: stop and plan smaller (by the overshoot plus a margin).
        this.#d.log?.(`local-llm ${id}: used ${measuredMiB} MiB, ${overBy} MiB over budget; retrying smaller`);
        budget = Math.max(0, budget - (overBy + 128) * MiB);
      } else {
        this.#d.log?.(`local-llm ${id}: server did not start (probably out of memory); retrying smaller`);
        budget = Math.max(0, budget - 384 * MiB);
      }
      proc.kill();
      await Promise.race([proc.exited, sleep(5000)]);
      if (plan.gpuLayers === 0) break;
    }
    await this.#d.record?.(undefined);
    throw new LocalLlmError(`${id} could not be loaded within the GPU memory limit, so nothing was started.`);
  }

  async #startCpuOnly(id: string, modelPath: string): Promise<LoadedModel> {
    const plan: Plan = { gpuLayers: 0, ctx: 2048, kv: 'f16', predictedMiB: 0, budgetMiB: 0, fullyOnGpu: false };
    const proc = this.#d.spawn(this.#d.exe, ['-m', modelPath, '--host', '127.0.0.1', '--port', String(this.#d.port), '-ngl', '0', '--parallel', '1', ...(this.#d.extraArgs ?? [])],
      { CUDA_VISIBLE_DEVICES: '-1' }); // hide the GPU: a CPU-only server must not even create a CUDA context
    await this.#d.record?.(proc.pid);
    if (!(await this.#waitUntilUp(proc))) {
      proc.kill();
      await this.#d.record?.(undefined);
      throw new LocalLlmError(`${id} did not start.`);
    }
    const model: LoadedModel = { id, baseUrl: this.baseUrl, plan, measuredMiB: 0 };
    this.#current = { model, proc };
    this.touch();
    return model;
  }

  #args(modelPath: string, plan: Plan): string[] {
    return [
      '-m', modelPath, '--host', '127.0.0.1', '--port', String(this.#d.port),
      '-ngl', String(plan.gpuLayers), '-c', String(plan.ctx),
      '-ctk', plan.kv, '-ctv', plan.kv, '-fa', 'on',
      '--parallel', '1', '--jinja', ...(this.#d.extraArgs ?? []),
    ];
  }

  async #waitUntilUp(proc: ServerProcess): Promise<boolean> {
    let dead = false;
    void proc.exited.then(() => { dead = true; });
    const deadline = Date.now() + (this.#d.startTimeoutMs ?? 120_000);
    while (Date.now() < deadline) {
      if (dead) return false;
      if (await this.#d.healthy(this.baseUrl).catch(() => false)) return true;
      await sleep(250);
    }
    return false;
  }
}
