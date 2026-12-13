/**
 * MCP client over stdio (Phase 5, spec Module 07): newline-delimited JSON-RPC 2.0.
 * MCP is only the transport. Authorization, approvals, rate limits and audit stay
 * in the gateway; every call reaches a server through `McpToolHost` and
 * `ToolGateway`, never directly. Servers run with least privilege: they get only
 * the environment we pass (plus the few variables a process needs to start).
 */
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { IntegrationAccount, ToolDef, ToolLevel } from './gateway.ts';
import type { ToolHost, ToolResult } from './execute.ts';

export interface McpServerConfig {
  command: string;
  args: string[];
  /** Environment for the server (credentials it needs, nothing else is inherited). */
  env?: Record<string, string>;
  cwd?: string;
  requestTimeoutMs?: number;
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

const BASE_ENV_KEYS = ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR'];
const DEFAULT_TIMEOUT_MS = 30_000;

function minimalEnv(extra: Record<string, string> | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of BASE_ENV_KEYS) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  return { ...env, ...extra };
}

interface Waiting {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class McpClient {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #timeout: number;
  readonly #waiting = new Map<number, Waiting>();
  #next = 1;
  #closed = false;

  private constructor(child: ChildProcessWithoutNullStreams, timeoutMs: number) {
    this.#child = child;
    this.#timeout = timeoutMs;
    createInterface({ input: child.stdout }).on('line', (line) => this.#onLine(line));
    child.stderr.on('data', () => {}); // server logs are not ours to show
    child.stdin.on('error', () => {});
    child.on('close', () => this.#failAll(new Error('MCP server exited')));
  }

  static async connect(config: McpServerConfig): Promise<McpClient> {
    const child = spawn(config.command, config.args, {
      env: minimalEnv(config.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(config.cwd ? { cwd: config.cwd } : {}),
    });
    const started = new Promise<void>((resolve, reject) => {
      child.once('error', (e) => reject(new Error(`MCP server could not start: ${e.message}`)));
      child.once('spawn', () => resolve());
    });
    await started;
    const client = new McpClient(child, config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      await client.#request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'jarvis', version: '0.1.0' } });
      client.#notify('notifications/initialized');
    } catch (e) {
      client.close();
      throw e;
    }
    return client;
  }

  async listTools(): Promise<McpToolInfo[]> {
    const r = (await this.#request('tools/list', {})) as { tools?: McpToolInfo[] };
    return r.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
    const r = (await this.#request('tools/call', { name, arguments: args })) as { content?: { type: string; text?: string }[]; isError?: boolean };
    const text = (r.content ?? []).map((p) => (p.type === 'text' ? p.text ?? '' : `[${p.type} omitted]`)).join('\n');
    return { content: text, isError: r.isError === true };
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#failAll(new Error('MCP client closed'));
    this.#child.kill();
  }

  #notify(method: string): void {
    this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  #request(method: string, params: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(new Error('MCP client closed'));
      const id = this.#next++;
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error(`MCP request ${method} timed out after ${this.#timeout} ms`));
      }, this.#timeout);
      this.#waiting.set(id, { resolve, reject, timer });
      this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  #onLine(line: string): void {
    if (!line.trim()) return;
    let msg: { id?: number; result?: unknown; error?: { message?: string } };
    try {
      msg = JSON.parse(line);
    } catch {
      return; // not a protocol line
    }
    if (msg.id === undefined) return;
    const w = this.#waiting.get(msg.id);
    if (!w) return;
    this.#waiting.delete(msg.id);
    clearTimeout(w.timer);
    if (msg.error) w.reject(new Error(msg.error.message ?? 'MCP error'));
    else w.resolve(msg.result);
  }

  #failAll(e: Error): void {
    for (const [id, w] of this.#waiting) {
      clearTimeout(w.timer);
      w.reject(e);
      this.#waiting.delete(id);
    }
  }
}

const titleCase = (s: string): string => {
  const t = s.replace(/[_-]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/**
 * Turn a server's tool list into gateway tools. Levels come from the owner's map;
 * a tool that is not in it is treated as high-impact (least privilege), so a
 * server cannot sneak in a new tool that acts without approval.
 */
export function toolsFromMcp(
  tools: readonly McpToolInfo[],
  opts: { app: string; external: boolean; levels: Record<string, ToolLevel>; destinationArgs?: Record<string, string[]> },
): ToolDef[] {
  return tools.map((t) => ({
    id: `${opts.app}.${t.name}`,
    app: opts.app,
    name: titleCase(t.name),
    level: opts.levels[t.name] ?? 'high_impact',
    external: opts.external,
    remoteName: t.name,
    ...(opts.destinationArgs?.[t.name] ? { destinationArgs: opts.destinationArgs[t.name]! } : {}),
  }));
}

/** ToolHost backed by MCP servers, one per app. */
export class McpToolHost implements ToolHost {
  readonly #servers: Record<string, McpClient>;
  constructor(servers: Record<string, McpClient>) {
    this.#servers = servers;
  }

  async call(tool: ToolDef, _account: IntegrationAccount | undefined, args: Record<string, unknown>): Promise<ToolResult> {
    const server = this.#servers[tool.app];
    if (!server) throw new Error(`No MCP server is connected for ${tool.app}.`);
    return server.callTool(tool.remoteName ?? tool.id.slice(tool.app.length + 1), args);
  }
}
