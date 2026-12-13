/**
 * Shared AI provider contracts (spec Part 5).
 * Pure types and constants only: no runtime dependencies.
 */

/** The concrete modes every connection and guarantee is judged by. */
export const AI_MODES = ['free', 'paid', 'local'] as const;
export type AiMode = (typeof AI_MODES)[number];

/**
 * What the owner can select: a concrete mode, or Smart (ADR-0009), which picks
 * the concrete mode per request (offline -> local; simple -> free;
 * complex -> paid), with each candidate still under its own mode's rules.
 */
export const MODE_SETTINGS = ['smart', 'free', 'paid', 'local'] as const;
export type ModeSetting = (typeof MODE_SETTINGS)[number];

export const CAPABILITIES = [
  'text',
  'streaming',
  'tool_calling',
  'structured_output',
  'vision',
  'audio',
  'embeddings',
  'reasoning',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Spec 5.3: what kind of account was connected. */
export type ConnectionType =
  | 'api' // provider-issued API credentials
  | 'oauth_product' // officially supported product integration
  | 'developer_tool' // e.g. Claude Code; never a generic inference endpoint
  | 'local_endpoint'; // model server operated by the user

/** Spec 5.8: where the model actually runs. */
export type Locality =
  | 'local_machine'
  | 'private_lan'
  | 'user_remote_server'
  | 'third_party_hosted'
  | 'cloud_provider';

/** Localities that count as "local" for Local Mode. */
export const LOCAL_LOCALITIES: readonly Locality[] = ['local_machine', 'private_lan', 'user_remote_server'];

/** How usage on a connection is paid for. */
export type BillingClass = 'free' | 'paid' | 'self_hosted';

/** Spec 5.6: may the router fall back to another account of the same provider? */
export type SameProviderAccountFallback = 'prohibited' | 'allowed';

export interface ProviderCatalogEntry {
  providerId: string;
  displayName: string;
  sameProviderAccountFallback: SameProviderAccountFallback;
  /** Link or citation for the provider terms that justify the fallback setting. */
  policyReference?: string;
}

export interface ModelInfo {
  modelId: string;
  capabilities: readonly Capability[];
  contextWindow: number;
}

/** Spec 5.2C: which workspaces or purposes a connection serves. Null = unassigned (available to all). */
export interface ConnectionAssignment {
  workspaceIds?: readonly string[];
  purposes?: readonly string[];
}

export interface ProviderConnection {
  id: string;
  providerId: string;
  label: string;
  connectionType: ConnectionType;
  locality: Locality;
  billing: BillingClass;
  enabled: boolean;
  healthy: boolean;
  quotaExhausted: boolean;
  /** Lower number = preferred. */
  priority: number;
  assignment: ConnectionAssignment | null;
  models: readonly ModelInfo[];
  /** The model Auto uses on this connection when it has what a request needs (owner's choice). */
  preferredModelId?: string;
}

/** Spec 5.9: one level of mode policy. */
export interface ModePolicyLayer {
  mode?: ModeSetting;
  /** Strict privacy: data in this scope must never leave local model servers. */
  localOnly?: boolean;
}

export interface ModePolicyLayers {
  global: ModePolicyLayer & { mode: ModeSetting };
  workspace?: ModePolicyLayer;
  project?: ModePolicyLayer;
  task?: ModePolicyLayer;
}

export interface ModeSettings {
  /** Spec 5.6: user pre-enabled local models as a Free Mode fallback. */
  localFallbackInFreeMode: boolean;
  /** Spec 5.8.1 */
  localEscalation: 'off' | 'ask_per_request';
}

export interface WorkspaceDataPolicy {
  workspaceId: string;
  /** If set, only these providers may receive this workspace's data. */
  allowedProviderIds?: readonly string[];
}

export interface RoutingRequest {
  requestId: string;
  userId: string;
  workspaceId: string;
  projectId?: string;
  workflowId?: string;
  agentId?: string;
  purpose?: string;
  /** Pre-request token estimate for budget checks (spec 5.7 cost estimation). */
  estimatedTokens?: UsageEstimate;
  /** The user explicitly confirmed the estimated cost of this request. */
  userConfirmedCost?: boolean;
  requiredCapabilities: readonly Capability[];
  minContextWindow?: number;
  /** True for tool actions with side effects; never auto-retried without an idempotency key. */
  nonIdempotent?: boolean;
  idempotencyKey?: string;
}

export interface UsageEstimate {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

export type ProviderErrorClass =
  | 'rate_limited'
  | 'quota_exhausted'
  | 'authentication_failure'
  | 'model_unavailable'
  | 'network_failure'
  | 'unsupported_capability'
  | 'provider_internal_error'
  | 'policy_violation';
