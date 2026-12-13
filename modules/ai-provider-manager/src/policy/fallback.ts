import type {
  AiMode,
  ModeSettings,
  ProviderCatalogEntry,
  ProviderErrorClass,
  RoutingRequest,
} from '@jarvis/contracts';
import type { Candidate } from './eligibility.ts';

/** Errors after which trying a different connection may help. */
const RECOVERABLE: ReadonlySet<ProviderErrorClass> = new Set([
  'rate_limited',
  'quota_exhausted',
  'authentication_failure',
  'model_unavailable',
  'network_failure',
  'provider_internal_error',
]);

export type PauseOption = 'wait' | 'switch_task_to_local' | 'switch_task_to_paid' | 'switch_task_to_free' | 'escalate_this_request';

export type FallbackDecision =
  | { kind: 'try'; candidate: Candidate; skipped: { connectionId: string; reason: string }[] }
  | { kind: 'fail'; reason: 'non_recoverable_error' | 'non_idempotent_without_key'; error: ProviderErrorClass }
  | {
      kind: 'pause';
      reason: 'no_eligible_connection';
      /** Choices offered to the user. Each one requires an explicit decision; none happens automatically. */
      options: PauseOption[];
      skipped: { connectionId: string; reason: string }[];
    };

export interface FallbackInput {
  mode: AiMode;
  settings: ModeSettings;
  localOnly: boolean;
  request: RoutingRequest;
  failed: Candidate;
  error: ProviderErrorClass;
  /** Remaining candidates in preference order (from findEligibleConnections). */
  remaining: readonly Candidate[];
  /** Connection IDs already attempted for this request. */
  attempted: ReadonlySet<string>;
  catalog: ReadonlyMap<string, ProviderCatalogEntry>;
}

/**
 * Spec 5.6 / 5.10 stage 7.
 * - Never leaves the effective mode (eligibility already guarantees this).
 * - Never moves to another account of the same provider when the provider's
 *   catalog entry says same-provider fallback is prohibited (the default).
 * - Never auto-retries non-idempotent actions without an idempotency key.
 * - When nothing remains, pauses and offers explicit choices.
 */
export function decideFallback(input: FallbackInput): FallbackDecision {
  const { failed, error, request } = input;

  if (!RECOVERABLE.has(error)) {
    return { kind: 'fail', reason: 'non_recoverable_error', error };
  }
  if (request.nonIdempotent && !request.idempotencyKey) {
    return { kind: 'fail', reason: 'non_idempotent_without_key', error };
  }

  // Every provider that already failed in this request, not just the last one:
  // after Gemini fails and then another provider fails, a sibling Gemini
  // account is still off limits (ADR-0002). Unknown providers default to safe.
  const failedProviders = new Set([failed.connection.providerId]);
  for (const c of input.remaining) if (input.attempted.has(c.connection.id)) failedProviders.add(c.connection.providerId);
  const prohibited = (providerId: string) =>
    failedProviders.has(providerId) && (input.catalog.get(providerId)?.sameProviderAccountFallback ?? 'prohibited') === 'prohibited';

  const skipped: { connectionId: string; reason: string }[] = [];
  for (const candidate of input.remaining) {
    const id = candidate.connection.id;
    if (id === failed.connection.id || input.attempted.has(id)) continue;
    if (prohibited(candidate.connection.providerId)) {
      skipped.push({ connectionId: id, reason: 'same_provider_account_fallback_prohibited' });
      continue;
    }
    return { kind: 'try', candidate, skipped };
  }

  return { kind: 'pause', reason: 'no_eligible_connection', options: pauseOptions(input), skipped };
}

function pauseOptions(input: FallbackInput): PauseOption[] {
  const options: PauseOption[] = ['wait'];
  switch (input.mode) {
    case 'free':
      if (!input.localOnly) options.push('switch_task_to_local', 'switch_task_to_paid');
      break;
    case 'paid':
      options.push('switch_task_to_local', 'switch_task_to_free');
      break;
    case 'local':
      if (!input.localOnly && input.settings.localEscalation === 'ask_per_request') {
        options.push('escalate_this_request');
      }
      break;
  }
  return options;
}
