/**
 * Local embeddings (spec 3.1). Embeddings are computed locally in every mode so
 * retrieval works offline and switching chat provider never re-indexes memory.
 * Every vector carries its model id and dimension; `embeddingChanged` lets the
 * store detect a model/dimension change and trigger a re-index.
 */
import { ProviderError } from '@jarvis/contracts';

export interface Embedding {
  vector: number[];
  model: string;
  dimension: number;
}

export interface Embedder {
  readonly model: string;
  embed(text: string): Promise<Embedding>;
  embedBatch(texts: readonly string[]): Promise<Embedding[]>;
}

export interface LlamaCppEmbedderOptions {
  /** The llama.cpp server root, e.g. http://127.0.0.1:8082. */
  baseUrl: string;
  /** Recorded with every vector. Keep it stable so stored vectors are not flagged as stale. */
  model: string;
  /** Called before each request, so a lazily started server is up first. */
  before?: () => Promise<void>;
  fetch?: typeof fetch;
}

const PROVIDER = 'llamacpp';

/** Embeddings from a local llama.cpp server (`llama-server --embedding`), through its OpenAI-style /v1/embeddings. */
export class LlamaCppEmbedder implements Embedder {
  readonly model: string;
  readonly #base: string;
  readonly #before: (() => Promise<void>) | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: LlamaCppEmbedderOptions) {
    this.model = options.model;
    this.#base = options.baseUrl.replace(/\/+$/, '');
    this.#before = options.before;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async embed(text: string): Promise<Embedding> {
    const [only] = await this.embedBatch([text]);
    return only!;
  }

  async embedBatch(texts: readonly string[]): Promise<Embedding[]> {
    if (texts.length === 0) return [];
    const vectors = await this.#call(texts);
    if (vectors.length !== texts.length) {
      throw new ProviderError(`embed returned ${vectors.length} vectors, expected ${texts.length}`, 'provider_internal_error', { providerId: PROVIDER });
    }
    return vectors.map((vector) => ({ vector, model: this.model, dimension: vector.length }));
  }

  async #call(input: readonly string[]): Promise<number[][]> {
    let res: Response;
    try {
      await this.#before?.();
      res = await this.#fetch(`${this.#base}/v1/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.model, input }),
      });
    } catch (e) {
      throw new ProviderError(`embed request failed: ${e instanceof Error ? e.message : String(e)}`, 'network_failure', { providerId: PROVIDER });
    }
    if (!res.ok) {
      let detail = res.statusText;
      try { detail = ((await res.json()) as { error?: { message?: string } | string }).error as string ?? detail; } catch { /* non-JSON */ }
      throw new ProviderError(`embed failed (${res.status}): ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`, res.status === 404 ? 'model_unavailable' : 'provider_internal_error', { providerId: PROVIDER, status: res.status });
    }
    const body = (await res.json()) as { data?: { embedding?: number[]; index?: number }[] };
    if (!Array.isArray(body.data) || body.data.some((d) => !Array.isArray(d.embedding))) throw new ProviderError('embed response had no embeddings', 'provider_internal_error', { providerId: PROVIDER });
    return [...body.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding!);
  }
}

/** True when a stored vector's model or dimension differs from the current embedder. */
export function embeddingChanged(stored: Pick<Embedding, 'model' | 'dimension'>, current: Pick<Embedding, 'model' | 'dimension'>): boolean {
  return stored.model !== current.model || stored.dimension !== current.dimension;
}
