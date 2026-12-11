/**
 * Minimal HTTP layer over node:http: routing, JSON bodies, bearer auth, SSE.
 * Zero dependencies so it runs and tests anywhere Node 22+ runs.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json', '.woff2': 'font/woff2',
};

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra facts a screen can act on (for example which host needs a login). Never secrets. */
  readonly details: Record<string, unknown> | undefined;
  constructor(status: number, code: string, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface RequestContext {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  headers: IncomingMessage['headers'];
  signal: AbortSignal;
  /** True when the caller is a paired phone or browser, not the desktop app itself. Owner-only actions refuse it. */
  viaDevice: boolean;
}

export interface SseWriter {
  send(event: string, data: unknown): void;
  close(): void;
}

export type Handler = (ctx: RequestContext, res: ResponseApi) => Promise<unknown | void>;

export interface ResponseApi {
  /** Switch this response to an SSE stream. The handler's return value is then ignored. */
  sse(): SseWriter;
  status(code: number): void;
}

interface Route { method: string; pattern: RegExp; keys: string[]; handler: Handler }

export interface AppOptions {
  /** Per-install token the desktop shell issues; every request must present it. */
  token: string;
  /** Paths that need no token. */
  publicPaths?: string[];
  /**
   * Browser origins allowed to call the API cross-origin: the desktop webview
   * (and the Vite dev server). CORS only lets the shell's UI read responses;
   * the bearer token is still required on every non-public request.
   */
  allowedOrigins?: string[];
  /** Is this the token of a paired device (phone or browser)? Such callers may use the app but not manage devices. */
  deviceAuth?: (token: string) => Promise<boolean>;
  /** A folder with the built web app. When set it is served at / (public: it holds no secrets), so a phone can open the app. */
  webDir?: string;
  log?: (line: string) => void;
}

export class App {
  readonly #routes: Route[] = [];
  readonly #token: Buffer;
  readonly #public: Set<string>;
  readonly #origins: Set<string>;
  readonly #log: (line: string) => void;
  readonly #deviceAuth: ((token: string) => Promise<boolean>) | undefined;
  readonly #webDir: string | undefined;

  constructor(options: AppOptions) {
    this.#deviceAuth = options.deviceAuth;
    this.#webDir = options.webDir ? resolve(options.webDir) : undefined;
    this.#token = Buffer.from(options.token);
    this.#public = new Set(options.publicPaths ?? []);
    this.#origins = new Set(options.allowedOrigins ?? []);
    this.#log = options.log ?? (() => {});
  }

  route(method: string, path: string, handler: Handler): this {
    const keys: string[] = [];
    const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k: string) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.#routes.push({ method, pattern, keys, handler });
    return this;
  }
  get(path: string, h: Handler) { return this.route('GET', path, h); }
  post(path: string, h: Handler) { return this.route('POST', path, h); }
  patch(path: string, h: Handler) { return this.route('PATCH', path, h); }
  put(path: string, h: Handler) { return this.route('PUT', path, h); }
  delete(path: string, h: Handler) { return this.route('DELETE', path, h); }

  /** Handle one request. Exposed for tests; `listen` wires it to a server. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    const ac = new AbortController();
    // Abort only when the client goes away before we finished responding.
    // (req 'close' fires as soon as the body is consumed, which would abort
    // every POST handler — and its provider fetch — immediately.)
    res.on('close', () => { if (!res.writableFinished) ac.abort(); });
    const started = Date.now();
    let status = 200;
    let streaming = false;

    // CORS: only the shell's own origins, on every response (incl. errors/SSE).
    const origin = req.headers.origin;
    const corsOk = typeof origin === 'string' && this.#origins.has(origin);
    if (corsOk) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
    }
    if (method === 'OPTIONS' && typeof origin === 'string') {
      status = corsOk ? 204 : 403;
      if (corsOk) {
        res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE');
        res.setHeader('access-control-allow-headers', 'authorization, content-type, accept');
        res.setHeader('access-control-max-age', '600');
      }
      res.writeHead(status);
      res.end();
      this.#log(`${method} ${url.pathname} ${status} ${Date.now() - started}ms`);
      return;
    }

    try {
      if (this.#webDir && (method === 'GET' || method === 'HEAD') && !url.pathname.startsWith('/api/')) {
        if (await this.#serveWeb(url.pathname, method, res)) return;
      }
      const who = this.#public.has(url.pathname) ? 'owner' : await this.#authorized(req);
      if (!who) throw new HttpError(401, 'unauthorized');

      const match = this.#match(method, url.pathname);
      if (!match) throw new HttpError(this.#routes.some((r) => r.pattern.test(url.pathname)) ? 405 : 404, 'not_found');

      const body = method === 'GET' || method === 'DELETE' ? undefined : await readJson(req);
      const ctx: RequestContext = { method, path: url.pathname, params: match.params, query: url.searchParams, body, headers: req.headers, signal: ac.signal, viaDevice: who === 'device' };

      const api: ResponseApi = {
        status: (c) => { status = c; },
        sse: () => {
          streaming = true;
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
          res.flushHeaders?.();
          return {
            send: (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
            close: () => { if (!res.writableEnded) res.end(); },
          };
        },
      };

      const out = await match.route.handler(ctx, api);
      if (streaming) { if (!res.writableEnded) res.end(); return; }
      if (out === undefined) { res.writeHead(status === 200 ? 204 : status); res.end(); return; }
      const json = JSON.stringify(out);
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
      res.end(json);
    } catch (e) {
      const err = e instanceof HttpError ? e : new HttpError(500, 'internal_error', e instanceof Error ? e.message : String(e));
      status = err.status;
      if (streaming) {
        if (!res.writableEnded) { res.write(`event: error\ndata: ${JSON.stringify({ code: err.code, message: err.message })}\n\n`); res.end(); }
      } else if (!res.headersSent) {
        const json = JSON.stringify({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
        res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
        res.end(json);
      }
      if (status >= 500) this.#log(`error ${method} ${url.pathname}: ${err.message}`);
    } finally {
      this.#log(`${method} ${url.pathname} ${status} ${Date.now() - started}ms`);
    }
  }

  listen(port: number, host = '127.0.0.1'): Promise<Server> {
    const server = createServer((req, res) => { void this.handle(req, res); });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(server));
    });
  }

  async #authorized(req: IncomingMessage): Promise<'owner' | 'device' | null> {
    const h = req.headers.authorization ?? '';
    if (!h.startsWith('Bearer ')) return null;
    const given = Buffer.from(h.slice(7));
    if (given.length === this.#token.length && timingSafeEqual(given, this.#token)) return 'owner';
    if (this.#deviceAuth && (await this.#deviceAuth(h.slice(7)))) return 'device';
    return null;
  }

  /** Serve a file of the built web app. A path with no file extension that is not found gets index.html (the app routes itself). */
  async #serveWeb(pathname: string, method: string, res: ServerResponse): Promise<boolean> {
    const root = this.#webDir!;
    let rel: string;
    try { rel = normalize(decodeURIComponent(pathname)); } catch { return false; }
    if (rel.includes('..')) return false;
    let file = join(root, rel);
    if (file !== root && !file.startsWith(root + sep)) return false;
    let info = await stat(file).catch(() => null);
    if (info?.isDirectory()) { file = join(file, 'index.html'); info = await stat(file).catch(() => null); }
    if (!info?.isFile()) {
      if (extname(rel)) return false;
      file = join(root, 'index.html');
      info = await stat(file).catch(() => null);
      if (!info?.isFile()) return false;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(method === 'HEAD' ? undefined : body);
    return true;
  }

  #match(method: string, path: string): { route: Route; params: Record<string, string> } | undefined {
    for (const route of this.#routes) {
      if (route.method !== method) continue;
      const m = route.pattern.exec(path);
      if (!m) continue;
      const params: Record<string, string> = {};
      route.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]!); });
      return { route, params };
    }
    return undefined;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 10 * 1024 * 1024) throw new HttpError(413, 'payload_too_large');
    chunks.push(c as Buffer);
  }
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

/** Tiny request-shape guard; Zod arrives with pnpm install and replaces this. */
export function expect<T>(cond: boolean, message: string): asserts cond {
  if (!cond) throw new HttpError(400, 'invalid_request', message);
}
export function requireString(v: unknown, name: string): string {
  expect(typeof v === 'string' && v.length > 0, `${name} must be a non-empty string`);
  return v as string;
}
export function optionalString(v: unknown, name: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  expect(typeof v === 'string', `${name} must be a string`);
  return v as string;
}
