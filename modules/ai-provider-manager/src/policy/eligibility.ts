import {
  LOCAL_LOCALITIES,
  type AiMode,
  type ModeSettings,
  type ProviderConnection,
  type RoutingRequest,
  type WorkspaceDataPolicy,
} from '@jarvis/contracts';

export type CandidateTier = 'assigned' | 'unassigned' | 'local_fallback';

export interface Candidate {
  connection: ProviderConnection;
  modelId: string;
  tier: CandidateTier;
  /** The concrete mode this candidate was judged under (Smart mixes tiers). */
  mode?: AiMode;
}

export type ExclusionReason =
  | 'disabled'
  | 'unhealthy'
  | 'quota_exhausted'
  | 'mode_mismatch'
  | 'developer_tool_not_inference'
  | 'workspace_data_policy'
  | 'assigned_elsewhere'
  | 'missing_capability';

export interface Exclusion {
  connectionId: string;
  reason: ExclusionReason;
}

export interface EligibilityResult {
  /** Ordered best-first. */
  candidates: Candidate[];
  excluded: Exclusion[];
}

export interface EligibilityInput {
  mode: AiMode;
  settings: ModeSettings;
  request: RoutingRequest;
  connections: readonly ProviderConnection[];
  workspacePolicy?: WorkspaceDataPolicy;
}

export function isLocalConnection(c: ProviderConnection): boolean {
  return c.connectionType === 'local_endpoint' && LOCAL_LOCALITIES.includes(c.locality);
}

/** Does this connection belong to the given mode? (Mode guarantees, spec 5.6-5.8.) */
export function connectionMatchesMode(c: ProviderConnection, mode: AiMode): boolean {
  switch (mode) {
    case 'free':
      return c.billing === 'free' && !isLocalConnection(c);
    case 'paid':
      return c.billing === 'paid' && !isLocalConnection(c);
    case 'local':
      return isLocalConnection(c);
  }
}

function assignmentTier(c: ProviderConnection, req: RoutingRequest): 'assigned' | 'unassigned' | 'elsewhere' {
  const a = c.assignment;
  if (!a || ((a.workspaceIds?.length ?? 0) === 0 && (a.purposes?.length ?? 0) === 0)) return 'unassigned';
  if (a.workspaceIds?.includes(req.workspaceId)) return 'assigned';
  if (req.purpose && a.purposes?.includes(req.purpose)) return 'assigned';
  return 'elsewhere';
}

const TIER_ORDER: Record<CandidateTier, number> = { assigned: 0, unassigned: 1, local_fallback: 2 };

/**
 * Spec 5.10 stages 1-3: policy, capability and availability filtering.
 * Never returns a connection outside the effective mode, except local models in
 * Free Mode when the user pre-enabled them as a fallback (they cost nothing).
 */
export function findEligibleConnections(input: EligibilityInput): EligibilityResult {
  const { mode, settings, request, connections, workspacePolicy } = input;
  const candidates: Candidate[] = [];
  const excluded: Exclusion[] = [];

  for (const c of connections) {
    const exclude = (reason: ExclusionReason) => excluded.push({ connectionId: c.id, reason });

    if (!c.enabled) { exclude('disabled'); continue; }
    if (c.connectionType === 'developer_tool') { exclude('developer_tool_not_inference'); continue; }

    let tier: CandidateTier;
    if (connectionMatchesMode(c, mode)) {
      const t = assignmentTier(c, request);
      if (t === 'elsewhere') { exclude('assigned_elsewhere'); continue; }
      tier = t;
    } else if (mode === 'free' && settings.localFallbackInFreeMode && isLocalConnection(c)) {
      tier = 'local_fallback';
    } else {
      exclude('mode_mismatch');
      continue;
    }

    if (workspacePolicy?.allowedProviderIds && !isLocalConnection(c) &&
        !workspacePolicy.allowedProviderIds.includes(c.providerId)) {
      exclude('workspace_data_policy');
      continue;
    }

    if (!c.healthy) { exclude('unhealthy'); continue; }
    if (c.quotaExhausted) { exclude('quota_exhausted'); continue; }

    const fits = (m: (typeof c.models)[number]) =>
      request.requiredCapabilities.every((cap) => m.capabilities.includes(cap)) &&
      m.contextWindow >= (request.minContextWindow ?? 0);
    // The owner's default model for this connection wins when it fits.
    const preferred = c.preferredModelId ? c.models.find((m) => m.modelId === c.preferredModelId && fits(m)) : undefined;
    const model = preferred ?? c.models.find(fits);
    if (!model) { exclude('missing_capability'); continue; }

    candidates.push({ connection: c, modelId: model.modelId, tier });
  }

  candidates.sort(
    (a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || a.connection.priority - b.connection.priority,
  );
  return { candidates, excluded };
}
