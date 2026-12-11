/**
 * Manual check on a real machine: plan, load, chat and measure GPU use, then stop.
 *   node --experimental-strip-types modules/local-llm/scripts/try-real.ts <llama-server> <model.gguf>
 */
import { LocalLlmManager, httpHealthy, nvidiaSmiProbe, readModelShape, spawnServer } from '../src/index.ts';

const [exe, model] = process.argv.slice(2);
if (!exe || !model) throw new Error('usage: try-real.ts <llama-server> <model.gguf>');

const before = await nvidiaSmiProbe();
console.log('GPU before:', before);
const mgr = new LocalLlmManager({ exe, port: 8090, gpu: nvidiaSmiProbe, shapeOf: readModelShape, spawn: spawnServer, healthy: httpHealthy(), log: (l) => console.log(l) });
try {
  const t0 = Date.now();
  const loaded = await mgr.ensure('qwen3-4b-instruct', model);
  console.log(`loaded in ${Date.now() - t0} ms`, JSON.stringify(loaded.plan), 'measured MiB:', loaded.measuredMiB);
  const t1 = Date.now();
  const res = await fetch(`${loaded.baseUrl}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Reply with the single word: ready' }], max_tokens: 20 }),
  });
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; timings?: { predicted_per_second?: number } };
  console.log(`reply in ${Date.now() - t1} ms:`, JSON.stringify(body.choices?.[0]?.message?.content), 'tok/s:', body.timings?.predicted_per_second);
  const during = await nvidiaSmiProbe();
  console.log('GPU during:', during, 'budget MiB:', loaded.plan.budgetMiB, 'used by model MiB:', before && during ? before.freeMiB - during.freeMiB : '?');
} finally {
  await mgr.stop();
  console.log('GPU after stop:', await nvidiaSmiProbe());
}
