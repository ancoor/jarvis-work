/**
 * Manual end-to-end check of the on-demand local models, with the real llama.cpp and model files:
 * the lazy chat adapter and the embedder the API uses. Run:
 *   node --experimental-strip-types apps/api/scripts/try-local.ts
 */
import { OpenAiCompatibleAdapter } from '@jarvis/ai-provider-manager';
import { LlamaCppEmbedder } from '@jarvis/memory';
import { nvidiaSmiProbe } from '@jarvis/local-llm';
import { CHAT_PORT, LazyLocalAdapter, createLocalModels, ensureEmbedder } from '../src/local-models.ts';

const local = createLocalModels(process.env, (l) => console.log(' ', l));
if (!local) throw new Error('llama.cpp is not installed');
const gpu = async () => { const g = await nvidiaSmiProbe(); return g ? `${g.totalMiB - g.freeMiB} MiB used / ${g.totalMiB}` : 'no GPU'; };
const running = () => `chat=${local.chat.status().running} embed=${local.embed.status().running}`;

console.log('1. at start       ', running(), '| GPU', await gpu());
const adapter = new LazyLocalAdapter(new OpenAiCompatibleAdapter({ providerId: 'llamacpp', baseUrl: `http://127.0.0.1:${CHAT_PORT}/v1/` }), local);
console.log('2. validate+list  ', JSON.stringify(await adapter.validateConnection()), JSON.stringify((await adapter.listModels()).map((m) => m.modelId)), running());

let t = Date.now();
let text = '';
for await (const ev of adapter.stream({ modelId: 'qwen3-4b-instruct', messages: [{ role: 'user', content: [{ type: 'text', text: 'Name one planet. One word.' }] }], maxOutputTokens: 20 })) {
  if (ev.type === 'text_delta') text += ev.text;
}
console.log(`3. first stream    "${text.trim()}" in ${Date.now() - t} ms (includes loading)`, running(), '| GPU', await gpu());

t = Date.now();
const r = await adapter.generate({ modelId: 'qwen3-4b-instruct', messages: [{ role: 'user', content: [{ type: 'text', text: 'Name one colour. One word.' }] }], maxOutputTokens: 20 });
console.log(`4. second request  "${r.text.trim()}" in ${Date.now() - t} ms (already loaded)`);

const embedder = new LlamaCppEmbedder({ baseUrl: local.embedUrl, model: 'nomic-embed-text', before: () => ensureEmbedder(local) });
const e = await embedder.embedBatch(['the cat sat on the mat', 'a kitten rested on a rug', 'quarterly tax filing deadline']);
const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));
console.log(`5. embeddings      dim=${e[0]!.dimension} similar=${cos(e[0]!.vector, e[1]!.vector).toFixed(3)} unrelated=${cos(e[0]!.vector, e[2]!.vector).toFixed(3)}`, running(), '| GPU', await gpu());

await local.chat.stop();
await local.embed.stop();
console.log('6. after stop      ', running(), '| GPU', await gpu());
