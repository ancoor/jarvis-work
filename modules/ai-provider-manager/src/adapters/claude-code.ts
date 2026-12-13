/**
 * Claude Code bridge adapter (ADR-0010). Talks to Claude through the owner's
 * own, locally installed and logged-in `claude` CLI (headless `-p`), so chat
 * rides their Claude subscription instead of an API key.
 *
 * What this is NOT: it never reads, copies or forwards the CLI's login token.
 * It starts the official binary as a subprocess, exactly as a person would in
 * a terminal. The CLI runs with no tools, no project settings, no MCP and no
 * saved session, under our own system prompt, in an empty temp directory, so
 * it behaves as a plain chat model and cannot touch files or run commands.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import {
  ProviderError,
  type Capability,
  type ChatMessage,
  type ConnectionHealth,
  type GenerateRequest,
  type GenerateResponse,
  type ModelInfo,
  type ProviderAdapter,
  type ProviderErrorClass,
  type StopReason,
  type StreamEvent,
  type Usage,
} from '@jarvis/contracts';

export const CLAUDE_CODE_PROVIDER_ID = 'claude-code';
const DEFAULT_SYSTEM = 'You are a helpful assistant.';

/** Starts `claude` with these args, feeds `stdin`, and yields stdout chunks. Rejects on a failed start or non-zero exit. */
export type ClaudeRun = (args: string[], stdin: string, signal?: AbortSignal) => AsyncIterable<string>;

export interface ClaudeCodeAdapterOptions {
  run?: ClaudeRun;
}

const MODELS: ModelInfo[] = ['opus', 'sonnet', 'haiku'].map((modelId) => ({
  modelId,
  capabilities: ['text', 'streaming', 'reasoning'] as Capability[],
  contextWindow: 200_000,
}));

export function buildClaudeArgs(req: Pick<GenerateRequest, 'modelId' | 'system'>): string[] {
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--no-session-persistence',
    '--tools', '',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--model', req.modelId,
    '--system-prompt', req.system?.trim() || DEFAULT_SYSTEM,
  ];
}

const textOf = (m: ChatMessage): string =>
  typeof m.content === 'string' ? m.content : m.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');

/** One user message goes through as is; a longer conversation becomes a transcript. */
export function buildClaudePrompt(messages: readonly ChatMessage[]): string {
  if (messages.length === 1 && messages[0]!.role === 'user') return textOf(messages[0]!);
  const turns = messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${textOf(m)}`);
  return `Conversation so far:\n\n${turns.join('\n\n')}`;
}

function classify(message: string): ProviderErrorClass {
  if (/usage limit|limit reached|rate.?limit|too many requests|overloaded/i.test(message)) return 'rate_limited';
  if (/credit|quota|billing/i.test(message)) return 'quota_exhausted';
  if (/\/login|not logged in|invalid api key|authentication|oauth|unauthori[sz]ed/i.test(message)) return 'authentication_failure';
  if (/selected model|model.*(not exist|not found|unavailable)|may not exist/i.test(message)) return 'model_unavailable';
  return 'provider_internal_error';
}

const err = (message: string, cls: ProviderErrorClass): ProviderError =>
  new ProviderError(message, cls, { providerId: CLAUDE_CODE_PROVIDER_ID });

const MISSING = 'Claude Code is not installed or not on PATH. Install it and run `claude` once to log in.';

/** The native binary on Windows (the npm shim is a .cmd, which can't take our arguments safely). */
export function resolveClaudeBinary(env: NodeJS.ProcessEnv = process.env): string {
  if (env['JARVIS_CLAUDE_BIN']) return env['JARVIS_CLAUDE_BIN'];
  if (process.platform !== 'win32') return 'claude';
  for (const dir of (env['PATH'] ?? '').split(delimiter).filter(Boolean)) {
    for (const candidate of [join(dir, 'claude.exe'), join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')]) {
      if (existsSync(candidate)) return candidate;
    }
    if (existsSync(join(dir, 'claude.cmd'))) {
      const exe = join(dirname(join(dir, 'claude.cmd')), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (existsSync(exe)) return exe;
    }
  }
  return 'claude';
}

const defaultRun: ClaudeRun = async function* (args, stdin, signal) {
  const cwd = await mkdtemp(join(tmpdir(), 'jarvis-claude-'));
  const child = spawn(resolveClaudeBinary(), args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const onAbort = () => child.kill();
  signal?.addEventListener('abort', onAbort, { once: true });
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
  child.stdin.on('error', () => {});
  child.stdin.end(stdin);
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
  exited.catch(() => {}); // surfaced below, not as an unhandled rejection
  try {
    for await (const chunk of child.stdout) yield (chunk as Buffer).toString('utf8');
    const code = await exited;
    if (code !== 0 && !signal?.aborted) throw new Error(`claude exited with code ${code}: ${stderr.trim().slice(0, 300)}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw Object.assign(new Error(MISSING), { code: 'ENOENT' });
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (child.exitCode === null) child.kill();
  }
};

interface WireLine {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  stop_reason?: string | null;
  usage?: Record<string, number>;
  event?: { type?: string; delta?: { type?: string; text?: string } };
  rate_limit_info?: { status?: string; rateLimitType?: string };
}

export class ClaudeCodeAdapter implements ProviderAdapter {
  readonly providerId = CLAUDE_CODE_PROVIDER_ID;
  readonly supportedCapabilities: readonly Capability[] = ['text', 'streaming', 'reasoning'];
  readonly #run: ClaudeRun;

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    this.#run = options.run ?? defaultRun;
  }

  async validateConnection(): Promise<ConnectionHealth> {
    const started = Date.now();
    try {
      await this.generate({ modelId: 'haiku', messages: [{ role: 'user', content: 'Reply with the word ok.' }], maxOutputTokens: 8 });
      return { ok: true, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started, message: 'Claude Code is signed in' };
    } catch (e) {
      const pe = this.#wrap(e);
      return { ok: false, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started, error: pe.classification, message: pe.message };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    return MODELS.map((m) => ({ ...m }));
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    let done: GenerateResponse | undefined;
    for await (const e of this.stream(request)) if (e.type === 'done') done = e.response;
    if (!done) throw err('Claude Code produced no response', 'provider_internal_error');
    return done;
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    if (request.tools?.length) throw err('Claude Code connections do not support tool calling', 'unsupported_capability');
    const text: string[] = [];
    let streamed = false;
    let final: WireLine | undefined;
    let buffer = '';

    const handle = function* (raw: string): Generator<StreamEvent> {
      if (!raw.trim()) return;
      let l: WireLine;
      try { l = JSON.parse(raw) as WireLine; } catch { return; }
      if (l.type === 'stream_event' && l.event?.type === 'content_block_delta' && l.event.delta?.type === 'text_delta' && l.event.delta.text) {
        streamed = true;
        text.push(l.event.delta.text);
        yield { type: 'text_delta', text: l.event.delta.text };
      } else if (l.type === 'rate_limit_event' && l.rate_limit_info?.status === 'rejected') {
        throw err(`Claude usage limit reached (${l.rate_limit_info.rateLimitType ?? 'subscription'})`, 'rate_limited');
      } else if (l.type === 'result') {
        final = l;
      }
    };

    try {
      for await (const chunk of this.#run(buildClaudeArgs(request), buildClaudePrompt(request.messages), request.signal)) {
        buffer += chunk;
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          yield* handle(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
      yield* handle(buffer);
    } catch (e) {
      throw this.#wrap(e);
    }

    if (!final) throw err('Claude Code ended without a result', 'provider_internal_error');
    if (final.is_error) throw err(final.result?.trim() || 'Claude Code reported an error', classify(final.result ?? ''));
    if (!streamed && final.result) {
      text.push(final.result);
      yield { type: 'text_delta', text: final.result };
    }
    const u = final.usage ?? {};
    const usage: Usage = {
      inputTokens: u['input_tokens'] ?? 0,
      outputTokens: u['output_tokens'] ?? 0,
      cacheWriteTokens: u['cache_creation_input_tokens'] ?? 0,
      cacheReadTokens: u['cache_read_input_tokens'] ?? 0,
    };
    const stopReason: StopReason = final.stop_reason === 'max_tokens' ? 'max_tokens' : 'end_turn';
    yield { type: 'done', response: { text: text.join(''), toolCalls: [], stopReason, usage, modelId: request.modelId } };
  }

  classifyError(error: unknown): ProviderErrorClass {
    return this.#wrap(error).classification;
  }

  #wrap(e: unknown): ProviderError {
    if (e instanceof ProviderError) return e;
    const message = e instanceof Error ? e.message : String(e);
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return err(MISSING, 'authentication_failure');
    if (e instanceof Error && e.name === 'AbortError') return err('Request cancelled', 'network_failure');
    return err(message, classify(message));
  }
}
