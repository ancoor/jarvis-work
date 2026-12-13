/**
 * Tool and integration gateway policy (Phase 5, spec Modules 07, 15, 17).
 * Pure: it decides what may happen; executing a tool (MCP) is a later layer.
 *
 * Guarantees encoded here:
 *  - Accounts: several per app, each tagged work or personal. A work account is
 *    not usable in a personal workspace (and vice versa) unless explicitly
 *    assigned, and two eligible accounts mean the owner chooses (never a silent pick).
 *  - Levels: read / write / high_impact. High-impact always needs approval.
 *  - Taint: with untrusted content in context, writes need approval even if
 *    pre-approved, and a URL carrying data is held (exfiltration guard).
 *  - Local-only workspaces never use external tools.
 *  - Secrets in outbound arguments are denied outright.
 *  - Silence is never approval.
 */

export type ToolLevel = 'read' | 'write' | 'high_impact';

export interface ToolDef {
  id: string;
  app: string;
  name: string;
  level: ToolLevel;
  /** Reaches a service outside this computer (needs an account, never allowed in local-only workspaces). */
  external: boolean;
  /** Arguments that name where data goes (recipient, channel, ...), shown in the approval prompt. */
  destinationArgs?: string[];
  /** The tool's name on its MCP server, when it differs from the id suffix. */
  remoteName?: string;
}

export type AccountKind = 'work' | 'personal';

export type AccountStatus = 'needs_sign_in' | 'connected' | 'error';

export interface IntegrationAccount {
  id: string;
  app: string;
  label: string;
  kind: AccountKind;
  enabled: boolean;
  /** Unset counts as connected. An account that is not signed in is never used. */
  status?: AccountStatus;
  /** Who signed in (for example the Google email), shown next to the name. */
  externalAccount?: string;
  /** Explicit assignment. Unset = the default pairing by kind (work <-> company workspaces). */
  workspaceIds?: string[];
}

export interface WorkspaceInfo {
  id: string;
  type: 'personal' | 'company' | 'research' | 'custom' | (string & {});
  localOnly: boolean;
}

export type AccountChoice =
  | { kind: 'ok'; account: IntegrationAccount }
  | { kind: 'choose'; candidates: IntegrationAccount[] }
  | { kind: 'none' };

const defaultKind = (ws: WorkspaceInfo): AccountKind => (ws.type === 'company' ? 'work' : 'personal');

/** The accounts a workspace may use for an app: assigned to it, or (when not assigned anywhere) of the kind that matches it. */
export function eligibleAccounts<A extends IntegrationAccount>(accounts: readonly A[], app: string, ws: WorkspaceInfo): A[] {
  return accounts.filter((a) => a.enabled && (a.status === undefined || a.status === 'connected') && a.app === app && (a.workspaceIds ? a.workspaceIds.includes(ws.id) : a.kind === defaultKind(ws)));
}

export function resolveAccount(accounts: readonly IntegrationAccount[], app: string, ws: WorkspaceInfo, requestedId?: string): AccountChoice {
  const eligible = accounts.filter((a) => a.enabled && (a.status === undefined || a.status === 'connected') && a.app === app && (a.workspaceIds ? a.workspaceIds.includes(ws.id) : a.kind === defaultKind(ws)));
  const pool = requestedId ? eligible.filter((a) => a.id === requestedId) : eligible;
  if (pool.length === 0) return { kind: 'none' };
  if (pool.length === 1) return { kind: 'ok', account: pool[0]! };
  return { kind: 'choose', candidates: pool };
}

// ---- secrets -----------------------------------------------------------------------------

const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{20,}/g,
  /ghp_[A-Za-z0-9]{30,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
];

export function findSecrets(text: string): string[] {
  return SECRET_PATTERNS.flatMap((re) => text.match(re) ?? []);
}

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((t, re) => t.replace(re, '[REDACTED]'), text);
}

// ---- decisions ---------------------------------------------------------------------------

export type ApprovalReason = 'high_impact' | 'tainted_write' | 'write_not_pre_approved' | 'url_with_data';

export interface ApprovalPrompt {
  action: string;
  account: string;
  targets: string[];
  dataPreview: string;
  untrustedSources: string[];
}

export type Decision =
  | { kind: 'allow' }
  | { kind: 'approve'; reasons: ApprovalReason[]; prompt: ApprovalPrompt }
  | { kind: 'deny'; reason: string };

export interface CallInput {
  tool: ToolDef;
  workspace: WorkspaceInfo;
  account?: IntegrationAccount | undefined;
  args: Record<string, unknown>;
  /** Where untrusted content in the agent's context came from; empty = clean. */
  untrustedSources: readonly string[];
  /** Tool ids the owner has pre-approved for writes. High-impact tools ignore this. */
  autoApprove: ReadonlySet<string>;
}

const PREVIEW = 600;
const clip = (s: string, n = PREVIEW): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/** A URL whose query or fragment could be smuggling context data out. */
function urlsCarryingData(args: Record<string, unknown>): string[] {
  return strings(args).flatMap((s) => s.match(/https?:\/\/[^\s"']+/g) ?? []).filter((u) => /[?#]/.test(u));
}

export function decide(i: CallInput): Decision {
  const { tool } = i;
  if (tool.external) {
    if (i.workspace.localOnly) return { kind: 'deny', reason: 'This workspace is local-only, so it cannot use services outside this computer.' };
    if (!i.account) return { kind: 'deny', reason: `No ${tool.app} account is available for this workspace. Connect one and assign it here.` };
    if (findSecrets(JSON.stringify(i.args)).length > 0) return { kind: 'deny', reason: 'The request contains what looks like a secret (an API key or private key), so it was blocked.' };
  }

  const tainted = i.untrustedSources.length > 0;
  const reasons: ApprovalReason[] = [];
  if (tool.level === 'high_impact') reasons.push('high_impact');
  else if (tool.level === 'write') {
    if (tainted) reasons.push('tainted_write');
    else if (!i.autoApprove.has(tool.id)) reasons.push('write_not_pre_approved');
  }
  if (tainted && tool.external && urlsCarryingData(i.args).length > 0) reasons.push('url_with_data');
  if (reasons.length === 0) return { kind: 'allow' };

  const targets = (tool.destinationArgs ?? []).flatMap((k) => strings(i.args[k]));
  return {
    kind: 'approve',
    reasons,
    prompt: {
      action: tool.name,
      account: i.account ? `${i.account.label} (${i.account.kind})` : 'none',
      targets,
      dataPreview: clip(JSON.stringify(i.args)),
      untrustedSources: [...i.untrustedSources],
    },
  };
}

// ---- approvals: silence is never approval ------------------------------------------------

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export class ApprovalRequest {
  readonly id: string;
  readonly #created: number;
  readonly #ttlMs: number;
  readonly #now: () => number;
  #decided: 'approved' | 'denied' | undefined;

  constructor(opts: { id: string; ttlMs: number; now?: () => number }) {
    this.id = opts.id;
    this.#now = opts.now ?? Date.now;
    this.#created = this.#now();
    this.#ttlMs = opts.ttlMs;
  }

  get status(): ApprovalStatus {
    if (this.#decided) return this.#decided;
    return this.#now() - this.#created >= this.#ttlMs ? 'expired' : 'pending';
  }

  /** Only an explicit yes while the request is still pending. */
  approve(): boolean {
    if (this.status !== 'pending') return false;
    this.#decided = 'approved';
    return true;
  }

  deny(): boolean {
    if (this.status !== 'pending') return false;
    this.#decided = 'denied';
    return true;
  }
}

// ---- rate limiting and audit -------------------------------------------------------------

export class TokenBucket {
  readonly #capacity: number;
  readonly #perMs: number;
  readonly #now: () => number;
  #tokens: number;
  #last: number;

  constructor(opts: { capacity: number; refillPerSecond: number; now?: () => number }) {
    this.#capacity = opts.capacity;
    this.#perMs = opts.refillPerSecond / 1000;
    this.#now = opts.now ?? Date.now;
    this.#tokens = opts.capacity;
    this.#last = this.#now();
  }

  take(): boolean {
    const now = this.#now();
    this.#tokens = Math.min(this.#capacity, this.#tokens + (now - this.#last) * this.#perMs);
    this.#last = now;
    if (this.#tokens < 1) return false;
    this.#tokens -= 1;
    return true;
  }
}

export interface AuditEntry {
  at: string;
  toolId: string;
  app: string;
  accountId: string | null;
  accountKind: AccountKind | null;
  workspaceId: string;
  decision: 'allow' | 'approve' | 'deny';
  argsPreview: string;
}

export function auditEntry(i: { tool: ToolDef; account?: IntegrationAccount | undefined; workspaceId: string; decision: AuditEntry['decision']; args: Record<string, unknown>; at: string }): AuditEntry {
  return {
    at: i.at,
    toolId: i.tool.id,
    app: i.tool.app,
    accountId: i.account?.id ?? null,
    accountKind: i.account?.kind ?? null,
    workspaceId: i.workspaceId,
    decision: i.decision,
    argsPreview: clip(redactSecrets(JSON.stringify(i.args))),
  };
}
