/**
 * Live smoke test for the Gemini adapter. Not run in CI.
 *
 *   GEMINI_API_KEY=AIza... node --experimental-strip-types scripts/smoke-gemini.ts [modelId]
 *
 * Makes 2 small requests (free tier is fine): list models, one streamed reply.
 */
import { GeminiAdapter } from '../src/adapters/gemini.ts';

const apiKey = process.env['GEMINI_API_KEY'];
if (!apiKey) {
  console.error('Set GEMINI_API_KEY (never commit it).');
  process.exit(1);
}

const adapter = new GeminiAdapter({ apiKey });

const health = await adapter.validateConnection();
console.log('health:', health);
if (!health.ok) process.exit(1);

const models = await adapter.listModels();
console.log(`models: ${models.length}`);
for (const m of models.slice(0, 8)) console.log(`  ${m.modelId}  ctx=${m.contextWindow}  ${m.capabilities.join(',')}`);

const modelId = process.argv[2] ?? models.find((m) => m.modelId.includes('flash'))?.modelId ?? models[0]?.modelId;
if (!modelId) throw new Error('No model available');
console.log('using:', modelId);

process.stdout.write('stream: ');
for await (const ev of adapter.stream({
  modelId,
  system: 'You are JARVIS, a concise assistant.',
  messages: [{ role: 'user', content: 'Reply with exactly: JARVIS online.' }],
  maxOutputTokens: 32,
})) {
  if (ev.type === 'text_delta') process.stdout.write(ev.text);
  if (ev.type === 'done') console.log('\nusage:', ev.response.usage, 'stop:', ev.response.stopReason, 'id:', ev.response.requestId);
}
