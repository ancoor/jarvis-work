import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderError } from '@jarvis/contracts';
import type { StreamEvent } from '@jarvis/contracts';
import { ClaudeCodeAdapter, buildClaudeArgs, buildClaudePrompt, type ClaudeRun } from '../src/adapters/claude-code.ts';

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const delta = (text: string) => line({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const result = (o: Record<string, unknown> = {}) =>
  line({ type: 'result', subtype: 'success', is_error: false, result: 'Hello there', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 3, cache_creation_input_tokens: 7, cache_read_input_tokens: 2 }, ...o });

/** A fake `claude` process: yields the given stdout chunks and records how it was started. */
function fakeRun(chunks: string[], seen: { args?: string[]; stdin?: string } = {}): ClaudeRun {
  return async function* (args, stdin) {
    seen.args = args;
    seen.stdin = stdin;
    for (const c of chunks) yield c;
  };
}

async function collect(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const req = { modelId: 'sonnet', messages: [{ role: 'user' as const, content: 'Hi' }] };

test('streams text deltas and finishes with the full text and usage', async () => {
  const a = new ClaudeCodeAdapter({ run: fakeRun([line({ type: 'system', subtype: 'init' }), delta('Hello'), delta(' there'), result()]) });
  const events = await collect(a.stream(req));
  assert.deepEqual(events.filter((e) => e.type === 'text_delta').map((e) => (e as { text: string }).text), ['Hello', ' there']);
  const done = events.at(-1);
  assert.equal(done?.type, 'done');
  if (done?.type !== 'done') return;
  assert.equal(done.response.text, 'Hello there');
  assert.equal(done.response.stopReason, 'end_turn');
  assert.deepEqual(done.response.usage, { inputTokens: 5, outputTokens: 3, cacheWriteTokens: 7, cacheReadTokens: 2 });
});

test('lines split across chunks are reassembled', async () => {
  const whole = delta('Hel') + delta('lo') + result({ result: 'Hello' });
  const a = new ClaudeCodeAdapter({ run: fakeRun([whole.slice(0, 40), whole.slice(40, 130), whole.slice(130)]) });
  assert.equal((await a.generate(req)).text, 'Hello');
});

test('with no streamed deltas, the final result text is used', async () => {
  const a = new ClaudeCodeAdapter({ run: fakeRun([result({ result: 'Only final' })]) });
  const events = await collect(a.stream(req));
  assert.equal((events.find((e) => e.type === 'text_delta') as { text: string }).text, 'Only final');
});

test('runs the CLI sandboxed: no tools, no project settings, no session saved, our own system prompt', async () => {
  const seen: { args?: string[]; stdin?: string } = {};
  const a = new ClaudeCodeAdapter({ run: fakeRun([result()], seen) });
  await a.generate({ ...req, system: 'You are JARVIS.' });
  const args = seen.args!.join(' ');
  for (const must of ['-p', '--output-format stream-json', '--include-partial-messages', '--no-session-persistence', '--model sonnet', '--system-prompt You are JARVIS.', '--strict-mcp-config', '--disable-slash-commands']) {
    assert.ok(args.includes(must), `missing ${must}`);
  }
  const i = seen.args!.indexOf('--tools');
  assert.equal(seen.args![i + 1], '');
  const j = seen.args!.indexOf('--setting-sources');
  assert.equal(seen.args![j + 1], '');
  assert.equal(seen.stdin, 'Hi', 'the prompt goes over stdin, not the command line');
});

test('buildClaudeArgs always sets a system prompt so Claude Code does not act as a coding agent', () => {
  const args = buildClaudeArgs({ modelId: 'haiku' });
  assert.ok(args.includes('--system-prompt'));
});

test('a multi-turn conversation becomes a transcript ending on the latest user message', () => {
  const p = buildClaudePrompt([
    { role: 'user', content: 'My name is Sam.' },
    { role: 'assistant', content: 'Hi Sam.' },
    { role: 'user', content: [{ type: 'text', text: 'What is my name?' }] },
  ]);
  assert.match(p, /User: My name is Sam\./);
  assert.match(p, /Assistant: Hi Sam\./);
  assert.match(p, /User: What is my name\?\s*$/);
});

test('error results are classified', async () => {
  const cases: [string, string][] = [
    ['Claude AI usage limit reached|1795232400', 'rate_limited'],
    ['5-hour limit reached', 'rate_limited'],
    ['Invalid API key · Please run /login', 'authentication_failure'],
    ['There is an issue with the selected model (nope). It may not exist', 'model_unavailable'],
    ['Something odd happened', 'provider_internal_error'],
  ];
  for (const [msg, cls] of cases) {
    const a = new ClaudeCodeAdapter({ run: fakeRun([result({ is_error: true, subtype: 'error', result: msg })]) });
    await assert.rejects(a.generate(req), (e: unknown) => e instanceof ProviderError && e.classification === cls, msg);
  }
});

test('a rate-limit event that rejects the request pauses with rate_limited', async () => {
  const ev = line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1795232400 } });
  const a = new ClaudeCodeAdapter({ run: fakeRun([ev]) });
  await assert.rejects(a.generate(req), (e: unknown) => e instanceof ProviderError && e.classification === 'rate_limited');
});

test('a missing CLI is reported as an authentication problem with a helpful message', async () => {
  const run: ClaudeRun = async function* () {
    throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  };
  const a = new ClaudeCodeAdapter({ run });
  const h = await a.validateConnection();
  assert.equal(h.ok, false);
  assert.match(h.message ?? '', /Claude Code/);
});

test('validateConnection does a tiny real chat and reports ok', async () => {
  const a = new ClaudeCodeAdapter({ run: fakeRun([delta('ok'), result({ result: 'ok' })]) });
  assert.equal((await a.validateConnection()).ok, true);
});

test('lists the model aliases the CLI accepts, chat only, no tool calling', async () => {
  const models = await new ClaudeCodeAdapter({ run: fakeRun([]) }).listModels();
  assert.deepEqual(models.map((m) => m.modelId), ['opus', 'sonnet', 'haiku']);
  assert.ok(models.every((m) => !m.capabilities.includes('tool_calling') && m.capabilities.includes('streaming')));
});

test('tool use is refused honestly rather than silently dropped', async () => {
  const a = new ClaudeCodeAdapter({ run: fakeRun([result()]) });
  await assert.rejects(
    a.generate({ ...req, tools: [{ name: 't', description: 'd', inputSchema: {} }] }),
    (e: unknown) => e instanceof ProviderError && e.classification === 'unsupported_capability',
  );
});
