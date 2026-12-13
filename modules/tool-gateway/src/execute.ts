/**
 * The tool gateway (Phase 5, spec Module 07): every tool call goes through
 * `ToolGateway.execute`, which picks the account, applies the policy in
 * gateway.ts, waits for approval when needed, rate-limits, calls the tool host
 * (MCP, later) and audits. Tool output is always labelled untrusted so callers
 * can track taint (Module 17).
 */
import { ApprovalRequest, TokenBucket, auditEntry, decide, resolveAccount } from './gateway.ts';
import type { ApprovalPrompt, ApprovalReason, AuditEntry, IntegrationAccount, ToolDef, WorkspaceInfo } from './gateway.ts';

export interface ToolResult {
  content: string;
  isError?: boolean;
  /** The same result as structured data, for screens (never given to a model: it reads `content`). */
  data?: unknown;
}

/** Runs a tool for real (an MCP client in production, a fake in tests). */
export interface ToolHost {
  call(tool: ToolDef, account: IntegrationAccount | undefined, args: Record<string, unknown>): Promise<ToolResult>;
}

export interface ExecuteRequest {
  toolId: string;
  workspace: WorkspaceInfo;
  args: Record<string, unknown>;
  /** Untrusted sources already in the caller's context (taint). */
  untrustedSources: readonly string[];
  /** The owner's choice when several accounts are eligible. */
  accountId?: string;
}

export type ExecuteResult =
  | { kind: 'ok'; content: string; data?: unknown; trust: 'untrusted'; source: string }
  | { kind: 'denied'; reason: string }
  | { kind: 'choose_account'; candidates: IntegrationAccount[] }
  | { kind: 'needs_approval'; approvalId: string; prompt: ApprovalPrompt; reasons: ApprovalReason[] }
  | { kind: 'rate_limited' }
  | { kind: 'error'; message: string };

export interface GatewayOptions {
  tools: readonly ToolDef[];
  accounts: () => Promise<IntegrationAccount[]>;
  host: ToolHost;
  audit: (entry: AuditEntry) => void;
  approvalTtlMs: number;
  rate: { capacity: number; refillPerSecond: number };
  autoApprove?: ReadonlySet<string>;
  now?: () => number;
}

interface Pending {
  request: ApprovalRequest;
  tool: ToolDef;
  account: IntegrationAccount | undefined;
  workspace: WorkspaceInfo;
  args: Record<string, unknown>;
  untrustedSources: readonly string[];
  prompt: ApprovalPrompt;
}

export class ToolGateway {
  readonly #o: GatewayOptions;
  readonly #tools: Map<string, ToolDef>;
  readonly #pending = new Map<string, Pending>();
  readonly #buckets = new Map<string, TokenBucket>();
  #seq = 0;

  constructor(options: GatewayOptions) {
    this.#o = options;
    this.#tools = new Map(options.tools.map((t) => [t.id, t]));
  }

  #now = (): number => (this.#o.now ?? Date.now)();
  #stamp = (): string => new Date(this.#now()).toISOString();

  #audit(tool: ToolDef, account: IntegrationAccount | undefined, workspaceId: string, decision: AuditEntry['decision'], args: Record<string, unknown>): void {
    this.#o.audit(auditEntry({ tool, account, workspaceId, decision, args, at: this.#stamp() }));
  }

  async execute(req: ExecuteRequest): Promise<ExecuteResult> {
    const tool = this.#tools.get(req.toolId);
    if (!tool) return { kind: 'denied', reason: `Unknown tool "${req.toolId}".` };

    let account: IntegrationAccount | undefined;
    if (tool.external) {
      const choice = resolveAccount(await this.#o.accounts(), tool.app, req.workspace, req.accountId);
      if (choice.kind === 'choose') return { kind: 'choose_account', candidates: choice.candidates };
      if (choice.kind === 'ok') account = choice.account;
    }

    const input = { tool, workspace: req.workspace, account, args: req.args, untrustedSources: req.untrustedSources, autoApprove: this.#o.autoApprove ?? new Set<string>() };
    const d = decide(input);
    if (d.kind === 'deny') {
      this.#audit(tool, account, req.workspace.id, 'deny', req.args);
      return { kind: 'denied', reason: d.reason };
    }
    if (d.kind === 'approve') {
      const approvalId = `appr-${this.#now()}-${++this.#seq}`;
      this.#pending.set(approvalId, {
        request: new ApprovalRequest({ id: approvalId, ttlMs: this.#o.approvalTtlMs, now: this.#now }),
        tool, account, workspace: req.workspace, args: req.args, untrustedSources: req.untrustedSources, prompt: d.prompt,
      });
      this.#audit(tool, account, req.workspace.id, 'approve', req.args);
      return { kind: 'needs_approval', approvalId, prompt: d.prompt, reasons: d.reasons };
    }
    return this.#run(tool, account, req.workspace.id, req.args);
  }

  /** The owner's answer to an approval. Only an explicit yes, while pending, runs the call, once. */
  async resolveApproval(id: string, approved: boolean): Promise<ExecuteResult> {
    const p = this.#pending.get(id);
    if (!p) return { kind: 'denied', reason: 'There is no such pending approval (it may have been used already).' };
    this.#pending.delete(id);
    if (p.request.status === 'expired') return { kind: 'denied', reason: 'That approval expired, so nothing was done. Ask again if you still want it.' };
    if (!approved) {
      p.request.deny();
      return { kind: 'denied', reason: 'You declined, so nothing was done.' };
    }
    if (!p.request.approve()) return { kind: 'denied', reason: 'That approval is no longer valid.' };
    // Hard denials (secrets, local-only) still apply after approval.
    const again = decide({ tool: p.tool, workspace: p.workspace, account: p.account, args: p.args, untrustedSources: p.untrustedSources, autoApprove: new Set([p.tool.id]) });
    if (again.kind === 'deny') return { kind: 'denied', reason: again.reason };
    return this.#run(p.tool, p.account, p.workspace.id, p.args);
  }

  /** Register more tools (for example after connecting an MCP server). */
  addTools(tools: readonly ToolDef[]): void {
    for (const t of tools) this.#tools.set(t.id, t);
  }

  listTools(): ToolDef[] {
    return [...this.#tools.values()];
  }

  /** Tools the model may be offered in this workspace: external ones need a usable, eligible account. */
  async availableTools(workspace: WorkspaceInfo): Promise<ToolDef[]> {
    const accounts = await this.#o.accounts();
    return this.listTools().filter((t) => (t.external ? !workspace.localOnly && resolveAccount(accounts, t.app, workspace).kind !== 'none' : true));
  }

  /** Each waiting approval knows the workspace it was asked in. With a workspace id, only that workspace's. */
  pendingApprovals(workspaceId?: string): { id: string; workspaceId: string; prompt: ApprovalPrompt }[] {
    const live: { id: string; workspaceId: string; prompt: ApprovalPrompt }[] = [];
    for (const [id, p] of this.#pending) {
      if (p.request.status === 'pending') { if (!workspaceId || p.workspace.id === workspaceId) live.push({ id, workspaceId: p.workspace.id, prompt: p.prompt }); }
      else this.#pending.delete(id);
    }
    return live;
  }

  async #run(tool: ToolDef, account: IntegrationAccount | undefined, workspaceId: string, args: Record<string, unknown>): Promise<ExecuteResult> {
    const key = `${account?.id ?? 'local'}/${tool.id}`;
    let bucket = this.#buckets.get(key);
    if (!bucket) {
      bucket = new TokenBucket({ capacity: this.#o.rate.capacity, refillPerSecond: this.#o.rate.refillPerSecond, now: this.#now });
      this.#buckets.set(key, bucket);
    }
    if (!bucket.take()) return { kind: 'rate_limited' };
    this.#audit(tool, account, workspaceId, 'allow', args);
    try {
      const out = await this.#o.host.call(tool, account, tool.app === 'tasks' ? { ...args, workspaceId } : args);
      if (out.isError) return { kind: 'error', message: out.content };
      return { kind: 'ok', content: out.content, ...(out.data !== undefined ? { data: out.data } : {}), trust: 'untrusted', source: account ? `${tool.name} via ${account.label}` : tool.name };
    } catch (e) {
      return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  }
}
