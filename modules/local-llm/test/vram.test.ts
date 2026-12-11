import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseGgufMetadata, planModel, predictedBytes, shapeFromMetadata, vramBudgetBytes } from '../src/index.ts';
import type { ModelShape } from '../src/index.ts';

const MiB = 1024 * 1024;
// Qwen3-4B (Q4_K_M) as found in Ollama: 36 blocks, 8 KV heads, head size 128, 2.5 GB file.
const qwen4b: ModelShape = { fileBytes: 2_497_280_480, layers: 36, kvHeads: 8, headDim: 128 };
const qwen17b: ModelShape = { fileBytes: 1_100_000_000, layers: 28, kvHeads: 8, headDim: 128 };

test('the budget never exceeds total minus the reserve, nor what is free now minus a margin', () => {
  assert.equal(vramBudgetBytes({ totalMiB: 4096, freeMiB: 4000 }), 3072 * MiB, 'reserve caps it');
  assert.equal(vramBudgetBytes({ totalMiB: 4096, freeMiB: 1500 }), 1244 * MiB, 'free memory caps it');
  assert.equal(vramBudgetBytes({ totalMiB: 4096, freeMiB: 100 }), 0, 'never negative');
});

test('a 4B model does not fit entirely on a 4 GB card: some layers stay on the CPU, inside the budget', () => {
  const budgetBytes = vramBudgetBytes({ totalMiB: 4096, freeMiB: 3300 });
  const plan = planModel({ shape: qwen4b, budgetBytes });
  assert.equal(plan.fullyOnGpu, false);
  assert.ok(plan.gpuLayers > 20 && plan.gpuLayers < 37, `got ${plan.gpuLayers}`);
  assert.equal(plan.ctx, 4096);
  assert.ok(predictedBytes(qwen4b, plan.gpuLayers, plan.ctx, plan.kv) <= budgetBytes);
});

test('a 1.7B model fits entirely on the GPU at 4096 context', () => {
  const plan = planModel({ shape: qwen17b, budgetBytes: vramBudgetBytes({ totalMiB: 4096, freeMiB: 3300 }) });
  assert.equal(plan.fullyOnGpu, true);
  assert.equal(plan.ctx, 4096);
  assert.ok(plan.predictedMiB <= plan.budgetMiB);
});

test('with almost no free memory the model runs on the CPU rather than crossing the limit', () => {
  const plan = planModel({ shape: qwen4b, budgetBytes: vramBudgetBytes({ totalMiB: 4096, freeMiB: 300 }) });
  assert.equal(plan.gpuLayers, 0);
  assert.equal(plan.predictedMiB, 0);
});

test('property: for any model and budget the plan never predicts more than the budget', () => {
  let seed = 7;
  const rnd = (lo: number, hi: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return lo + (seed % (hi - lo + 1)); };
  for (let i = 0; i < 500; i++) {
    const shape: ModelShape = { fileBytes: rnd(300, 9000) * MiB, layers: rnd(12, 64), kvHeads: rnd(2, 16), headDim: [64, 96, 128][rnd(0, 2)]! };
    const budgetBytes = rnd(0, 4096) * MiB;
    const plan = planModel({ shape, budgetBytes });
    const used = predictedBytes(shape, plan.gpuLayers, plan.ctx, plan.kv);
    assert.ok(plan.gpuLayers === 0 || used <= budgetBytes, `shape ${JSON.stringify(shape)} budget ${budgetBytes / MiB} used ${used / MiB}`);
  }
});

function ggufBuffer(entries: [string, number, Buffer][]): Buffer {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(entries.length), ...entries.flatMap(([k, t, v]) => [str(k), u32(t), v])]);
}

test('reads the model shape from a GGUF header', () => {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const str = (s: string) => { const l = Buffer.alloc(8); l.writeBigUInt64LE(BigInt(s.length)); return Buffer.concat([l, Buffer.from(s)]); };
  const buf = ggufBuffer([
    ['general.architecture', 8, str('qwen3')],
    ['qwen3.block_count', 4, u32(36)],
    ['qwen3.attention.head_count', 4, u32(32)],
    ['qwen3.attention.head_count_kv', 4, u32(8)],
    ['qwen3.attention.key_length', 4, u32(128)],
    ['qwen3.embedding_length', 4, u32(2560)],
  ]);
  assert.deepEqual(shapeFromMetadata(parseGgufMetadata(buf), 1000), { fileBytes: 1000, layers: 36, kvHeads: 8, headDim: 128 });
  assert.throws(() => parseGgufMetadata(Buffer.from('nope0000')), /Not a GGUF/);
  assert.throws(() => parseGgufMetadata(buf.subarray(0, 60)), RangeError);
});
