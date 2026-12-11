import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LocalLlmError, LocalLlmManager, resolveOllamaModel, unloadOllama } from '../src/index.ts';
import type { GpuInfo, ManagerDeps, ModelShape, ServerProcess } from '../src/index.ts';

const shape: ModelShape = { fileBytes: 2_497_280_480, layers: 36, kvHeads: 8, headDim: 128 };

/** A pretend machine: tracks live servers and how much GPU memory each takes. */
function machine(opts: { totalMiB?: number; baseUsedMiB?: number; usePerServer?: (args: string[]) => number; failStart?: (n: number) => boolean } = {}) {
  const total = opts.totalMiB ?? 4096;
  const base = opts.baseUsedMiB ?? 800;
  const live = new Map<number, number>();
  const events: string[] = [];
  let maxLive = 0;
  let spawns = 0;
  const usedNow = () => base + [...live.values()].reduce((a, b) => a + b, 0);
  const deps: ManagerDeps = {
    exe: 'llama-server', port: 8081, startTimeoutMs: 500,
    gpu: async (): Promise<GpuInfo> => ({ totalMiB: total, freeMiB: total - usedNow() }),
    shapeOf: async () => shape,
    healthy: async () => live.size > 0,
    unloadOthers: async () => { events.push('unload-others'); },
    spawn: (_exe, args, env): ServerProcess => {
      const n = ++spawns;
      if (env) events.push(`env ${JSON.stringify(env)}`);
      const pid = 1000 + n;
      let done!: (c: number | null) => void;
      const exited = new Promise<number | null>((r) => { done = r; });
      if (opts.failStart?.(n)) { setImmediate(() => done(1)); events.push(`spawn-fail-${n}`); return { pid, kill: () => {}, exited }; }
      live.set(pid, opts.usePerServer ? opts.usePerServer(args) : 2000);
      maxLive = Math.max(maxLive, live.size);
      events.push(`spawn-${n} ${args[args.indexOf('-m') + 1]} ngl=${args[args.indexOf('-ngl') + 1]}`);
      return { pid, kill: () => { live.delete(pid); events.push(`kill-${n}`); done(0); }, exited };
    },
  };
  return { deps, events, live, maxLive: () => maxLive };
}

test('one model at a time: switching stops the old server before the new one starts', async () => {
  const m = machine();
  const mgr = new LocalLlmManager(m.deps);
  await mgr.ensure('a', 'a.gguf');
  await mgr.ensure('b', 'b.gguf');
  assert.equal(m.maxLive(), 1);
  assert.ok(m.events.indexOf('kill-1') < m.events.findIndex((e) => e.startsWith('spawn-2')));
  assert.equal(mgr.status().model?.id, 'b');
  await mgr.stop();
});

test('simultaneous requests for different models are queued, never loaded at the same time', async () => {
  const m = machine();
  const mgr = new LocalLlmManager(m.deps);
  await Promise.all([mgr.ensure('a', 'a.gguf'), mgr.ensure('b', 'b.gguf'), mgr.ensure('a', 'a.gguf')]);
  assert.equal(m.maxLive(), 1);
  await mgr.stop();
  assert.equal(m.live.size, 0);
});

test('asking for the model that is already running does not restart it', async () => {
  const m = machine();
  const mgr = new LocalLlmManager(m.deps);
  await mgr.ensure('a', 'a.gguf');
  await mgr.ensure('a', 'a.gguf');
  assert.equal(m.events.filter((e) => e.startsWith('spawn')).length, 1);
  await mgr.stop();
});

test('the first load asks other engines (Ollama) to let go of the GPU', async () => {
  const m = machine();
  const mgr = new LocalLlmManager(m.deps);
  await mgr.ensure('a', 'a.gguf');
  assert.ok(m.events.includes('unload-others'));
  await mgr.stop();
});

test('if real GPU use goes past the budget, it is stopped and retried smaller', async () => {
  // Real use is 640 MiB + 64 MiB per layer, plus a surprise 1500 MiB above 20 layers (a bad estimate).
  const m = machine({ usePerServer: (args) => { const ngl = Number(args[args.indexOf('-ngl') + 1]); return 640 + ngl * 64 + (ngl > 20 ? 1500 : 0); } });
  const mgr = new LocalLlmManager(m.deps);
  const loaded = await mgr.ensure('a', 'a.gguf');
  assert.ok(loaded.measuredMiB <= loaded.plan.budgetMiB);
  assert.ok(m.events.some((e) => e.startsWith('kill-1')), 'the first server was stopped');
  assert.equal(m.maxLive(), 1);
  await mgr.stop();
});

test('if it can never fit, loading fails and nothing is left running', async () => {
  const m = machine({ usePerServer: () => 5000 });
  const mgr = new LocalLlmManager(m.deps);
  await assert.rejects(mgr.ensure('a', 'a.gguf'), LocalLlmError);
  assert.equal(m.live.size, 0);
  assert.equal(mgr.status().running, false);
});

test('a server that crashes on start (out of memory) is retried with a smaller plan', async () => {
  const m = machine({ failStart: (n) => n === 1 });
  const mgr = new LocalLlmManager(m.deps);
  const loaded = await mgr.ensure('a', 'a.gguf');
  assert.equal(loaded.id, 'a');
  assert.equal(m.live.size, 1);
  await mgr.stop();
});

test('the server is stopped after a quiet period, giving the memory back', async () => {
  const m = machine();
  const mgr = new LocalLlmManager({ ...m.deps, idleMs: 30 });
  await mgr.ensure('a', 'a.gguf');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(m.live.size, 0);
  assert.equal(mgr.status().running, false);
});

test('without an NVIDIA GPU the model runs on the CPU', async () => {
  const m = machine();
  const mgr = new LocalLlmManager({ ...m.deps, gpu: async () => undefined });
  await mgr.ensure('a', 'a.gguf');
  assert.ok(m.events.some((e) => /ngl=0/.test(e)));
  await mgr.stop();
});

test('finds the model file of an Ollama model, and unloads what Ollama holds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ollama-'));
  await mkdir(join(dir, 'manifests', 'registry.ollama.ai', 'library', 'qwen3'), { recursive: true });
  await writeFile(join(dir, 'manifests', 'registry.ollama.ai', 'library', 'qwen3', '4b-instruct'), JSON.stringify({ layers: [{ mediaType: 'application/vnd.ollama.image.template', digest: 'sha256:t' }, { mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:abc' }] }));
  assert.equal(await resolveOllamaModel('qwen3:4b-instruct', dir), join(dir, 'blobs', 'sha256-abc'));

  const calls: string[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${String(url)} ${init?.body ?? ''}`);
    return new Response(JSON.stringify({ models: [{ name: 'qwen3:4b' }] }));
  }) as typeof fetch;
  assert.deepEqual(await unloadOllama('http://x', f), ['qwen3:4b']);
  assert.ok(calls.some((c) => c.includes('"keep_alive":0')));
  assert.deepEqual(await unloadOllama('http://x', (async () => { throw new Error('down'); }) as typeof fetch), []);
});

test('a CPU-only model (embeddings) never touches the GPU planner and passes its extra flags', async () => {
  const m = machine();
  let shapeReads = 0;
  const mgr = new LocalLlmManager({ ...m.deps, cpuOnly: true, extraArgs: ['--embedding'], shapeOf: async () => { shapeReads++; return shape; } });
  const loaded = await mgr.ensure('embed', 'e.gguf');
  assert.equal(shapeReads, 0);
  assert.equal(loaded.plan.gpuLayers, 0);
  assert.equal(loaded.measuredMiB, 0);
  assert.ok(m.events.some((e) => /ngl=0/.test(e)));
  await mgr.stop();
});

test('a CPU-only server is started with the GPU hidden, a GPU server is not', async () => {
  const cpu = machine();
  await new LocalLlmManager({ ...cpu.deps, cpuOnly: true }).ensure('e', 'e.gguf');
  assert.ok(cpu.events.includes('env {"CUDA_VISIBLE_DEVICES":"-1"}'));
  const gpu = machine();
  await new LocalLlmManager(gpu.deps).ensure('c', 'c.gguf');
  assert.equal(gpu.events.some((e) => e.startsWith('env ')), false);
});
