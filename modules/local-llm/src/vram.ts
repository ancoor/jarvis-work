/**
 * GPU memory planning for a local model (llama.cpp). Pure arithmetic: given the model's
 * size and shape and a hard memory budget, choose how many layers to put on the GPU and
 * how large a context to allow, so the predicted use never crosses the budget.
 *
 * The estimate is deliberately conservative (it errs high). The manager also measures real
 * use after loading and backs off if the prediction was wrong.
 */
const MiB = 1024 * 1024;

export interface GpuInfo {
  totalMiB: number;
  /** Free right now, with everything else on the machine already counted. */
  freeMiB: number;
}

export type KvType = 'f16' | 'q8_0' | 'q4_0';
const KV_BYTES: Record<KvType, number> = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 };

export interface ModelShape {
  /** Size of the model file in bytes. */
  fileBytes: number;
  /** Transformer blocks (GGUF `block_count`). */
  layers: number;
  kvHeads: number;
  headDim: number;
}

export interface BudgetOptions {
  /** Left for Windows, the desktop and your other apps. Default 1024 MiB. */
  reserveMiB?: number;
  /** Kept free below whatever is free now. Default 256 MiB. */
  marginMiB?: number;
}

/** The most this program may use: never above total - reserve, and never above what is free now minus a margin. */
export function vramBudgetBytes(gpu: GpuInfo, o: BudgetOptions = {}): number {
  const hard = gpu.totalMiB - (o.reserveMiB ?? 1024);
  const now = gpu.freeMiB - (o.marginMiB ?? 256);
  return Math.max(0, Math.min(hard, now)) * MiB;
}

export function kvBytes(shape: ModelShape, ctx: number, kv: KvType, gpuLayers: number): number {
  const perToken = 2 * shape.layers * shape.kvHeads * shape.headDim * KV_BYTES[kv];
  const onGpu = Math.min(gpuLayers, shape.layers) / shape.layers;
  return perToken * ctx * onGpu;
}

/** CUDA context + compute buffers. Only paid when something runs on the GPU. */
const FIXED_OVERHEAD = 640 * MiB;

export function predictedBytes(shape: ModelShape, gpuLayers: number, ctx: number, kv: KvType): number {
  if (gpuLayers <= 0) return 0;
  const weights = (shape.fileBytes * Math.min(gpuLayers, shape.layers + 1)) / (shape.layers + 1);
  return weights + kvBytes(shape, ctx, kv, gpuLayers) + FIXED_OVERHEAD;
}

export interface Plan {
  /** Pass as -ngl. 0 means CPU only. */
  gpuLayers: number;
  ctx: number;
  kv: KvType;
  predictedMiB: number;
  budgetMiB: number;
  fullyOnGpu: boolean;
}

export interface PlanInput {
  shape: ModelShape;
  budgetBytes: number;
  /** Context you would like. Default 4096. */
  wantCtx?: number;
  /** Never go below this context. Default 2048. */
  minCtx?: number;
  kv?: KvType;
}

/** Biggest GPU share that fits: keep the wanted context, then drop layers; as a last resort shrink the context. */
export function planModel(i: PlanInput): Plan {
  const kv = i.kv ?? 'q8_0';
  const want = i.wantCtx ?? 4096;
  const min = i.minCtx ?? 2048;
  const all = i.shape.layers + 1;
  const make = (gpuLayers: number, ctx: number): Plan => ({
    gpuLayers, ctx, kv,
    predictedMiB: Math.round(predictedBytes(i.shape, gpuLayers, ctx, kv) / MiB),
    budgetMiB: Math.round(i.budgetBytes / MiB),
    fullyOnGpu: gpuLayers >= all,
  });
  const fits = (g: number, c: number) => predictedBytes(i.shape, g, c, kv) <= i.budgetBytes;

  // 1. Whole model at the wanted context, then at smaller contexts down to the minimum.
  for (let ctx = want; ctx >= min; ctx = Math.floor(ctx / 2)) if (fits(all, ctx)) return make(all, ctx);
  // 2. Offload fewer layers, first at a useful context, then at the minimum.
  for (const ctx of [Math.max(min, Math.min(want, 4096)), min]) {
    for (let g = all - 1; g >= 1; g--) if (fits(g, ctx)) return make(g, ctx);
  }
  // 3. Nothing fits on the GPU: run on the CPU.
  return make(0, Math.max(min, Math.min(want, 4096)));
}
