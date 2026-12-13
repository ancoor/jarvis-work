/**
 * The owner's one active model (docs/architecture/active-model.md). Pure: given the candidates the eligibility rules already
 * allow, decides what the active choice (a mode, plus optionally one pinned model) changes.
 *
 * Rule order, strongest first: workspace local-only, workspace mode and allowed providers, budget, a connection assigned to this
 * purpose, the active model, Auto inside the effective mode. The first four are applied BEFORE this function (they decide which
 * candidates exist and their order); the pin is only ever chosen from those candidates, so it can never step outside the
 * eligible set. The router never crosses modes to satisfy a capability (AGENTS.md mode guarantees).
 */
import type { ModeSetting, ProviderConnection, RoutingRequest } from '@jarvis/contracts';
import type { Candidate, Exclusion } from './eligibility.ts';

export interface ModelPin {
  connectionId: string;
  modelId: string;
}

/** A mode, plus optionally one model inside it. No pin = Auto inside the mode. */
export interface ActiveChoice {
  mode: ModeSetting;
  pin?: ModelPin;
}

export type ActiveReason =
  | 'local_only'
  | 'workspace_mode'
  | 'provider_not_allowed'
  | 'assigned'
  | 'pin_unavailable'
  | 'pin_missing_capability'
  | 'pin_too_small'
  | 'budget_paused';

export interface ActiveNotice {
  reason: ActiveReason;
  /** One plain sentence for the owner. */
  detail: string;
  wanted?: ModelPin;
  /** What actually answered (filled in by the router once it knows). */
  used?: ModelPin;
}

/** Purposes where a pinned model that cannot answer pauses with options instead of being replaced (feature plug-ins add theirs: `extra`). */
export const STRICT_PURPOSES: readonly string[] = ['chat'];
export const isStrictPurpose = (purpose: string | undefined, extra: readonly string[] = []): boolean => purpose !== undefined && (STRICT_PURPOSES.includes(purpose) || extra.includes(purpose));

/** Reasons that come from a rule that outranks the active model: the active model quietly loses, nothing pauses. */
const RULE_REASONS: ReadonlySet<ActiveReason> = new Set(['local_only', 'workspace_mode', 'provider_not_allowed', 'assigned']);
export const isRuleReason = (r: ActiveReason): boolean => RULE_REASONS.has(r);

export interface ApplyActiveInput {
  active?: ActiveChoice | undefined;
  /** Whether a workspace/task layer (not the global setting) decided the mode. */
  modeOverridden: boolean;
  /** Strict privacy applies (workspace local-only or a Private chat). */
  localOnly: boolean;
  /** Eligible candidates, best first (assignment tiers already applied). */
  candidates: readonly Candidate[];
  excluded: readonly Exclusion[];
  connections: readonly ProviderConnection[];
  request: RoutingRequest;
  /** Chat-like: only the pin is tried; if it cannot answer, the caller pauses. */
  strict: boolean;
}

export interface ApplyActiveResult {
  candidates: Candidate[];
  notice?: ActiveNotice;
  /** The pin was honoured (it leads, or is the only candidate). */
  pinned: boolean;
  /** Strict and the pin cannot answer: no candidates, the caller pauses and offers choices. */
  blocked: boolean;
}

const TIER_RANK = { assigned: 0, unassigned: 1, local_fallback: 2 } as const;

export function applyActive(input: ApplyActiveInput): ApplyActiveResult {
  const pin = input.active?.pin;
  const all = [...input.candidates];
  if (!pin) return { candidates: all, pinned: false, blocked: false };

  const notice = (reason: ActiveReason, detail: string): ActiveNotice => ({ reason, detail, wanted: pin });
  /** The pin lost to a rule: Auto inside the effective mode. */
  const ruled = (reason: ActiveReason, detail: string): ApplyActiveResult => ({ candidates: all, notice: notice(reason, detail), pinned: false, blocked: false });
  /** The pin could not answer: chat pauses, everything else carries on inside the mode. */
  const cannot = (reason: ActiveReason, detail: string): ApplyActiveResult =>
    input.strict
      ? { candidates: [], notice: notice(reason, detail), pinned: false, blocked: true }
      : { candidates: all, notice: notice(reason, detail), pinned: false, blocked: false };

  const conn = input.connections.find((c) => c.id === pin.connectionId);
  if (!conn) return ruled('pin_unavailable', 'The model you chose is no longer connected, so JARVIS picked one for you.');

  const cand = all.find((c) => c.connection.id === pin.connectionId);
  if (!cand) {
    const why = input.excluded.find((e) => e.connectionId === pin.connectionId)?.reason;
    switch (why) {
      case 'mode_mismatch':
        if (input.localOnly) return ruled('local_only', 'This workspace stays on your computer, so JARVIS used your local model.');
        if (input.modeOverridden) return ruled('workspace_mode', 'This workspace has its own rule for which models it may use, so JARVIS chose one that fits it.');
        return cannot('pin_unavailable', 'The model you chose is not available in this mode.');
      case 'workspace_data_policy':
        return ruled('provider_not_allowed', 'This workspace does not allow that provider, so JARVIS chose another one.');
      case 'assigned_elsewhere':
        return ruled('assigned', 'That connection is set aside for other work, so JARVIS chose another one.');
      case 'missing_capability':
        return cannot('pin_missing_capability', 'The model you chose cannot do what this needs.');
      default:
        return cannot('pin_unavailable', 'The model you chose is not responding right now.');
    }
  }

  const model = conn.models.find((m) => m.modelId === pin.modelId);
  if (!model) return cannot('pin_unavailable', 'The model you chose is no longer offered by its connection.');
  if (!input.request.requiredCapabilities.every((cap) => model.capabilities.includes(cap))) {
    return cannot('pin_missing_capability', 'The model you chose cannot do what this needs (for example, read images).');
  }
  if (model.contextWindow < (input.request.minContextWindow ?? 0)) {
    return cannot('pin_too_small', 'The model you chose cannot hold this much text at once.');
  }

  // A connection assigned to this purpose (or workspace) keeps beating the active model.
  const bestTier = TIER_RANK[all[0]!.tier];
  if (TIER_RANK[cand.tier] > bestTier) return ruled('assigned', 'A connection you set aside for this kind of work was used instead of your chosen model.');

  const lead: Candidate = { ...cand, modelId: pin.modelId };
  return { candidates: input.strict ? [lead] : [lead, ...all.filter((c) => c.connection.id !== pin.connectionId)], pinned: true, blocked: false };
}

/**
 * Why the owner's choice is not what answers "here" (this workspace or chat), for the line "Using your local model here".
 * Null when the active choice applies as it is.
 */
export function explainHere(input: { globalMode: ModeSetting; effectiveMode: ModeSetting; localOnly: boolean; notice?: ActiveNotice | undefined }): ActiveReason | null {
  if (input.localOnly && input.globalMode !== 'local') return 'local_only';
  if (!input.localOnly && input.effectiveMode !== input.globalMode) return 'workspace_mode';
  if (input.notice && isRuleReason(input.notice.reason)) return input.notice.reason;
  return null;
}
