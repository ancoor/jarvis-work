/**
 * Live smoke test for the Anthropic adapter. Not run in CI.
 *
 *   ANTHROPIC_API_KEY=sk-ant-... node --experimental-strip-types scripts/smoke-anthropic.ts [modelId]
 *
 * Makes 3 small paid requests: list models, count tokens, one streamed reply.
 */
import { AnthropicAdapter } from '../src/adapters/anthropic.ts';

const apiKey = process.env['ANTHROPIC_API_KEY'];
if (!apiKey) {
  console.error('Set ANTHROPIC_API_KEY (never commit it).');
  process.exit(1);
}

const adapter = new AnthropicAdapter({ apiKey });

const health = await adapter.validateConnection();
console.log('health:', health);
if (!health.ok) process.exit(1);

const models = await adapter.listModels();
console.log(`models: ${models.length}`);
for (const m of models.slice(0, 5)) console.log(`  ${m.modelId}  ctx=${m.contextWindow}  ${m.capabilities.join(',')}`);

const modelId = process.argv[2] ?? models[0]?.modelId;
if (!modelId) throw new Error('No model available');

const request = {
  modelId,
  system: 'You are JARVIS, a concise assistant.',
  messages: [{ role: 'user' as const, content: 'Reply with exactly: JARVIS online.' }],
  maxOutputTokens: 32,
};

console.log('input tokens:', await adapter.countTokens(request));

process.stdout.write('stream: ');
for await (const ev of adapter.stream(request)) {
  if (ev.type === 'text_delta') process.stdout.write(ev.text);
  if (ev.type === 'done') console.log('\nusage:', ev.response.usage, 'stop:', ev.response.stopReason, 'req:', ev.response.requestId);
}
