/**
 * Local models on demand (llama.cpp). Nothing is loaded when JARVIS starts: the chat model
 * is started the first time a request needs it and stopped after a quiet period, and the
 * embedding model (CPU only, no GPU memory) the same way. Health checks and model listing
 * never start anything. GPU use is planned and measured by @jarvis/local-llm.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Capability, ConnectionHealth, GenerateRequest, GenerateResponse, ModelInfo, ProviderAdapter, ProviderErrorClass, StreamEvent } from '@jarvis/contracts';
import { LocalLlmManager, httpHealthy, nvidiaSmiProbe, pidFileHooks, readModelShape, spawnServer } from '@jarvis/local-llm';

export const CHAT_MODEL_ID = 'qwen3-4b-instruct';
export const EMBED_MODEL_ID = 'nomic-embed-text';
export const CHAT_PORT = 8080;
export const EMBED_PORT = 8082;

/** Where JARVIS keeps its own files (models, the llama.cpp build). */
export function jarvisDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env['JARVIS_DATA_DIR']) return env['JARVIS_DATA_DIR'];
  if (process.platform === 'win32') return join(env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'JARVIS');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'JARVIS');
  return join(env['XDG_DATA_HOME'] ?? join(homedir(), '.local', 'share'), 'jarvis');
}

export interface LocalModels {
  chat: LocalLlmManager;
  embed: LocalLlmManager;
  chatModelPath: string;
  embedModelPath: string;
  hasChatModel: boolean;
  hasEmbedModel: boolean;
  embedUrl: string;
}

/** Returns undefined when llama.cpp is not installed, so the app simply has no local models. */
export function createLocalModels(env: NodeJS.ProcessEnv = process.env, log: (l: string) => void = console.log): LocalModels | undefined {
  const dir = jarvisDataDir(env);
  const exe = env['JARVIS_LLAMA_EXE'] ?? join(dir, 'llama.cpp', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  if (!existsSync(exe)) return undefined;
  const chatModelPath = env['JARVIS_LLAMA_MODEL'] ?? join(dir, 'models', 'qwen3-4b-instruct.gguf');
  const embedModelPath = env['JARVIS_EMBED_MODEL'] ?? join(dir, 'models', 'nomic-embed-text.gguf');
  const reserveMiB = env['JARVIS_GPU_RESERVE_MIB'] ? Number(env['JARVIS_GPU_RESERVE_MIB']) : undefined;
  const common = { exe, healthy: httpHealthy(), spawn: spawnServer, shapeOf: readModelShape, gpu: nvidiaSmiProbe, log };
  return {
    chat: new LocalLlmManager({
      ...common, port: CHAT_PORT, idleMs: 10 * 60_000,
      ...(reserveMiB ? { budget: { reserveMiB } } : {}),
      ...pidFileHooks(join(dir, 'llama-chat.pid')),
    }),
    embed: new LocalLlmManager({
      ...common, port: EMBED_PORT, idleMs: 5 * 60_000, cpuOnly: true,
      extraArgs: ['--embedding', '--pooling', 'mean', '-c', '2048', '-b', '2048', '-ub', '2048'],
      ...pidFileHooks(join(dir, 'llama-embed.pid')),
    }),
    chatModelPath, embedModelPath,
    hasChatModel: existsSync(chatModelPath),
    hasEmbedModel: existsSync(embedModelPath),
    embedUrl: `http://127.0.0.1:${EMBED_PORT}`,
  };
}

/** Make sure the embedding server is up (used before each embedding request). */
export async function ensureEmbedder(local: LocalModels): Promise<void> {
  await local.embed.ensure(EMBED_MODEL_ID, local.embedModelPath);
  local.embed.touch();
}

const CAPS: Capability[] = ['text', 'streaming'];

/**
 * Wraps the llama.cpp chat adapter: the server is started on the first generate/stream and
 * not before. While it is stopped, connection checks and model listing answer from the files
 * on disk instead of waking the model.
 */
export class LazyLocalAdapter implements ProviderAdapter {
  readonly providerId: string;
  readonly supportedCapabilities: readonly Capability[];
  readonly #inner: ProviderAdapter;
  readonly #local: LocalModels;

  constructor(inner: ProviderAdapter, local: LocalModels) {
    this.#inner = inner;
    this.#local = local;
    this.providerId = inner.providerId;
    this.supportedCapabilities = inner.supportedCapabilities;
  }

  #running = (): boolean => this.#local.chat.status().running;

  async validateConnection(): Promise<ConnectionHealth> {
    if (this.#running()) return this.#inner.validateConnection();
    const ok = this.#local.hasChatModel;
    return { ok, checkedAt: new Date().toISOString(), ...(ok ? { message: 'Ready. The local model loads when first used.' } : { error: 'model_unavailable' as ProviderErrorClass, message: 'The local model file was not found.' }) };
  }

  async listModels(): Promise<ModelInfo[]> {
    if (this.#running()) return this.#inner.listModels();
    return this.#local.hasChatModel ? [{ modelId: CHAT_MODEL_ID, capabilities: CAPS, contextWindow: 4096 }] : [];
  }

  async #start(): Promise<void> {
    await this.#local.chat.ensure(CHAT_MODEL_ID, this.#local.chatModelPath);
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    await this.#start();
    try {
      return await this.#inner.generate(request);
    } finally {
      this.#local.chat.touch();
    }
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    await this.#start();
    try {
      yield* this.#inner.stream(request);
    } finally {
      this.#local.chat.touch();
    }
  }

  classifyError(error: unknown): ProviderErrorClass {
    return this.#inner.classifyError(error);
  }
}
