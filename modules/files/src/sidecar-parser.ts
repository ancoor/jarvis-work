/**
 * Parser implementation that calls the Python ML sidecar (spec Module 16, 2.3).
 * The sidecar runs on 127.0.0.1 with a shared token the backend minted; this
 * client posts the bytes as multipart and maps the result to ParsedDocument.
 */
import type { ParseInput, ParsedDocument, Parser } from './ports.ts';

export interface SidecarParserOptions {
  /** e.g. http://127.0.0.1:PORT */
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
  /** Per-parse timeout; large PDFs can be slow. Default 120s. */
  timeoutMs?: number;
}

export class SidecarParser implements Parser {
  readonly #baseUrl: string;
  readonly #token: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: SidecarParserOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, '');
    this.#token = options.token;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? 120_000;
  }

  async parse(input: ParseInput): Promise<ParsedDocument> {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(input.bytes)], { type: input.mediaType }), input.filename);
    form.append('media_type', input.mediaType);

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.#timeoutMs);
    let res: Response;
    try {
      res = await this.#fetch(`${this.#baseUrl}/parse`, {
        method: 'POST',
        headers: this.#token ? { authorization: `Bearer ${this.#token}` } : {},
        body: form,
        signal: ac.signal,
      });
    } catch (e) {
      throw new Error(`parse sidecar unreachable: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new Error(`parse failed (${res.status}): ${detail}`);
    }
    const body = (await res.json()) as { text?: string; pageCount?: number | null; title?: string | null };
    const doc: ParsedDocument = { text: body.text ?? '' };
    if (typeof body.pageCount === 'number') doc.pageCount = body.pageCount;
    if (typeof body.title === 'string' && body.title !== '') doc.title = body.title;
    return doc;
  }

  async health(): Promise<boolean> {
    try {
      const res = await this.#fetch(`${this.#baseUrl}/health`);
      return res.ok;
    } catch {
      return false;
    }
  }
}
