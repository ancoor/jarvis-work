/**
 * Router execution engine (spec 5.10). Pure orchestration over the policy
 * engine and adapters: select → (budget) → execute → classify → retry /
 * fallback / pause → record. No I/O of its own except through injected ports.
 */
import {
  ProviderError,
  AI_MODES,
  type AiMode,
  type GenerateRequest,
  type GenerateResponse,
  type ModePolicyLayers,
  type ModeSetting,
  type ModeSettings,
  type ProviderAdapter,
  type ProviderCatalogEntry,
  type ProviderConnection,
  type ProviderErrorClass,
  type RoutingRequest,
  type StreamEvent,
  type Usage,
  type WorkspaceDataPolicy,
} from '@jarvis/contracts';
import { resolveEffectiveMode } from './policy/resolve-mode.ts';
import { findEligibleConnections, type Candidate, type Exclusion } from './policy/eligibility.ts';
import { decideFallback, type PauseOption } from './policy/fallback.ts';
import { assessComplexity, smartPlan, type ComplexityAssessment } from './policy/smart.ts';
import { applyActive, explainHere, isStrictPurpose, type ActiveChoice, type ActiveNotice, type ActiveReason, type ModelPin } from './policy/active.ts';
import { validateAgainstSchema } from './schema-validate.ts';

// ---------- Ports ----------

export interface RoutingContext {
  layers: ModePolicyLayers;
  settings: ModeSettings;
  connections: readonly ProviderConnection[];
  catalog: ReadonlyMap<string, ProviderCatalogEntry>;
  workspacePolicy?: WorkspaceDataPolicy;
  userAuthorizedPrivacyOverride?: boolean;
  /** Whether the internet is reachable (Smart sends everything local when not). Default true. */
  online?: boolean;
  /**
   * The owner's one active model (docs/architecture/active-model.md): the mode is `layers.global.mode`, this adds the optional
   * pinned model. Applied after every rule that outranks it (privacy, workspace, assignment); it can never leave the eligible set.
   */
  active?: ActiveChoice;
  /** The owner's chosen model is gone (its connection was removed or no longer lists it); resolution is Auto in the mode. */
  activeProblem?: 'missing';
}

export interface BudgetCheck {
  allow: boolean;
  reason?: string;
}

/** Implemented in P1-08. Consulted only for paid connections. */
export interface BudgetGate {
  check(input: { request: RoutingRequest; connection: ProviderConnection; modelId: string }): Promise<BudgetCheck>;
}

export interface RoutingAttempt {
  connectionId: string;
  providerId: string;
  modelId: string;
  outcome: 'ok' | ProviderErrorClass;
  latencyMs: number;
}

export interface RoutingRecord {
  requestId: string;
  userId: string;
  workspaceId: string;
  mode: AiMode;
  outcome: 'ok' | 'error' | 'pause' | 'policy_conflict';
  connectionId?: string;
  providerId?: string;
  modelId?: string;
  usage?: Usage;
  latencyMs: number;
  attempts: RoutingAttempt[];
  skipped: { connectionId: string; reason: string }[];
  excluded: Exclusion[];
  selectionReason: string;
  recordedAt: string;
}

export interface RoutingRecorder {
  record(record: RoutingRecord): void | Promise<void>;
}

export interface RouterOptions {
  adapterFor(connection: ProviderConnection): ProviderAdapter | Promise<ProviderAdapter>;
  recorder: RoutingRecorder;
  budget?: BudgetGate;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Retry the same connection once when retry-after is at most this many seconds. */
  maxSameConnectionRetryAfterSeconds?: number;
  /** Purposes that are strict besides the built-in ones (a feature plug-in adds its own). */
  strictPurposes?: readonly string[];
}

// ---------- Results ----------

export interface LockedSession {
  /** What the owner selected; 'smart' picks the concrete mode per request. */
  mode: ModeSetting;
  localOnly: boolean;
  eligibleConnectionIds: readonly string[];
  settings: ModeSettings;
  lockedAt: string;
  /**
   * A model the user chose for this conversation (spec 5.2 "control over model
   * choice"). Always one of `eligibleConnectionIds`, so a pin can never step
   * outside the locked mode. When set, only the pin is tried: no silent
   * fallback to a model the user did not choose.
   */
  pin?: ModelPin;
}

/** The provider failure that left nothing else to try (so the user sees why). */
export interface PauseCause {
  classification: ProviderErrorClass;
  message: string;
  providerId: string;
  modelId: string;
}

export type { ModelPin };

export type PinResult = { kind: 'ok'; session: LockedSession } | { kind: 'not_eligible'; detail: string };

export type RouteResult =
  | { kind: 'ok'; response: GenerateResponse; structured?: unknown; connectionId: string; providerId: string; modelId: string; mode: AiMode; smart?: ComplexityAssessment; notice?: ActiveNotice }
  | { kind: 'error'; error: ProviderError; connectionId?: string }
  | { kind: 'pause'; reason: 'no_eligible_connection' | 'budget_exhausted'; options: PauseOption[]; excluded: Exclusion[]; detail?: string; cause?: PauseCause; notice?: ActiveNotice }
  | { kind: 'policy_conflict'; detail: string };

/** What `Router.preview` says would happen for a request (no provider is called). */
export interface RoutePreview {
  selected?: { connectionId: string; providerId: string; modelId: string; contextWindow: number; mode: AiMode; label: string };
  /** The smallest memory among every model that could answer (Auto may fall back to any of them). */
  minContextWindow?: number;
  /** The owner's pinned model leads. */
  pinned: boolean;
  notice?: ActiveNotice;
  /** Why the owner's own choice does not apply here, if a rule is the reason ('local_only' = "Using your local model here"). */
  here: ActiveReason | null;
  effectiveMode: ModeSetting;
  localOnly: boolean;
  /** Nothing can answer right now. */
  blocked?: 'none' | 'pin_unavailable' | 'budget_paused' | 'policy_conflict';
  detail?: string;
}

export type LockResult = { kind: 'ok'; session: LockedSession } | { kind: 'policy_conflict'; detail: string };

const RETRYABLE_SAME_CONNECTION: ReadonlySet<ProviderErrorClass> = new Set(['rate_limited', 'provider_internal_error']);

export class Router {
  readonly budget: BudgetGate | undefined;
  readonly #adapterFor: RouterOptions['adapterFor'];
  readonly #recorder: RoutingRecorder;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  readonly #maxRetryAfter: number;
  readonly #strictPurposes: readonly string[];

  constructor(options: RouterOptions) {
    this.#adapterFor = options.adapterFor;
    this.#recorder = options.recorder;
    this.budget = options.budget;
    this.#sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#now = options.now ?? (() => Date.now());
    this.#maxRetryAfter = options.maxSameConnectionRetryAfterSeconds ?? 10;
    this.#strictPurposes = options.strictPurposes ?? [];
  }

  /** Spec 5.9 session locking: capture the effective policy for a workflow. */
  lockSession(ctx: RoutingContext, request: RoutingRequest): LockResult {
    const resolved = resolveEffectiveMode(ctx.layers, { userAuthorizedPrivacyOverride: ctx.userAuthorizedPrivacyOverride ?? false });
    if (!resolved.ok) return { kind: 'policy_conflict', detail: resolved.detail };
    const effective = resolved.effective.mode;
    const candidates = effective === 'smart'
      ? AI_MODES.flatMap((m) => this.#eligible(ctx, m, request).candidates)
      : this.#eligible(ctx, effective, request).candidates;
    const session: LockedSession = Object.freeze({
      mode: resolved.effective.mode,
      localOnly: resolved.effective.localOnly,
      eligibleConnectionIds: Object.freeze(candidates.map((c) => c.connection.id)),
      settings: ctx.settings,
      lockedAt: new Date(this.#now()).toISOString(),
    });
    return { kind: 'ok', session };
  }

  /** Pin (or with `null`, unpin) a model for a locked conversation. */
  pinSession(ctx: RoutingContext, session: LockedSession, pin: ModelPin | null): PinResult {
    if (pin === null) {
      const { pin: _drop, ...rest } = session;
      return { kind: 'ok', session: Object.freeze(rest) };
    }
    if (!session.eligibleConnectionIds.includes(pin.connectionId)) {
      return { kind: 'not_eligible', detail: `That connection is not available in ${session.mode} mode.` };
    }
    const connection = ctx.connections.find((c) => c.id === pin.connectionId);
    if (!connection || !connection.models.some((m) => m.modelId === pin.modelId)) {
      return { kind: 'not_eligible', detail: `That connection does not offer ${pin.modelId}.` };
    }
    return { kind: 'ok', session: Object.freeze({ ...session, pin: Object.freeze({ ...pin }) }) };
  }

  async generate(ctx: RoutingContext, request: RoutingRequest, gen: GenerateRequest, session?: LockedSession): Promise<RouteResult> {
    return this.#run(ctx, request, gen, session, async (adapter, g) => adapter.generate(g));
  }

  /**
   * Streams events to `onEvent`. Falls back to another connection only if the
   * failed attempt emitted nothing yet; once output reached the caller, an error
   * is returned as-is (spec: never silently restart visible work).
   */
  async stream(ctx: RoutingContext, request: RoutingRequest, gen: GenerateRequest, onEvent: (e: StreamEvent) => void, session?: LockedSession): Promise<RouteResult> {
    return this.#run(ctx, request, gen, session, async (adapter, g) => {
      let emitted = false;
      let final: GenerateResponse | undefined;
      try {
        for await (const ev of adapter.stream(g)) {
          if (ev.type === 'done') { final = ev.response; break; }
          emitted = true;
          onEvent(ev);
        }
      } catch (e) {
        if (emitted) throw new StreamAbortedAfterOutput(e);
        throw e;
      }
      if (!final) throw new ProviderError('Stream ended without a final response', 'provider_internal_error', { providerId: adapter.providerId });
      onEvent({ type: 'done', response: final });
      return final;
    });
  }

  // ---------- Core loop ----------

  async #run(
    ctx: RoutingContext,
    request: RoutingRequest,
    gen: GenerateRequest,
    session: LockedSession | undefined,
    execute: (adapter: ProviderAdapter, gen: GenerateRequest) => Promise<GenerateResponse>,
  ): Promise<RouteResult> {
    const started = this.#now();
    const attempts: RoutingAttempt[] = [];
    const skipped: { connectionId: string; reason: string }[] = [];

    const planned = this.#plan(ctx, request, session, lastUserText(gen));
    if (planned.kind === 'conflict') {
      await this.#record(ctx, request, 'policy_conflict', { mode: ctx.layers.global.mode === 'smart' ? 'local' : ctx.layers.global.mode, started, attempts, skipped, excluded: [], selectionReason: planned.detail });
      return { kind: 'policy_conflict', detail: planned.detail };
    }
    const { mode, localOnly, settings, smart, excluded, notice } = planned;
    const { candidates } = planned;
    skipped.push(...planned.skipped);
    const pinned = planned.pinned;
    const concrete = (c?: Candidate): AiMode => c?.mode ?? (mode === 'smart' ? 'local' : mode);

    const attempted = new Set<string>();
    let candidate: Candidate | undefined = candidates[0];
    let selectionReason = candidate
      ? pinned ? `pinned by the user (${candidate.modelId})`
        : smart ? `smart: ${smart.level}${smart.reasons.length ? ` (${smart.reasons.join(', ')})` : ''} -> ${concrete(candidate)}`
        : `best eligible (${candidate.tier}, priority ${candidate.connection.priority})`
      : planned.blocked ? 'pinned model unavailable' : 'no eligible connection';

    while (candidate) {
      attempted.add(candidate.connection.id);

      if (candidate.connection.billing === 'paid' && this.budget) {
        const check = await this.budget.check({ request, connection: candidate.connection, modelId: candidate.modelId });
        if (!check.allow) {
          await this.#record(ctx, request, 'pause', { mode: concrete(candidate), started, attempts, skipped, excluded, selectionReason: `budget: ${check.reason ?? 'denied'}` });
          const budgetNotice: ActiveNotice = { reason: 'budget_paused', detail: 'Your spending limit was reached, so this paid model is paused.', wanted: { connectionId: candidate.connection.id, modelId: candidate.modelId } };
          return { kind: 'pause', reason: 'budget_exhausted', options: ['wait', 'switch_task_to_free', 'switch_task_to_local'], excluded, notice: budgetNotice, ...(check.reason ? { detail: check.reason } : {}) };
        }
      }

      // A connection whose adapter cannot be built (e.g. its stored credential
      // cannot be decrypted) fails like any other attempt: the fallback rules
      // decide what happens next, instead of ending the whole request.
      let adapter: ProviderAdapter | undefined;
      let unavailable: ProviderError | undefined;
      try {
        adapter = await this.#adapterFor(candidate.connection);
      } catch (e) {
        unavailable = new ProviderError(`adapter unavailable: ${e instanceof Error ? e.message : String(e)}`, 'authentication_failure', { providerId: candidate.connection.providerId });
      }
      const g: GenerateRequest = { ...gen, modelId: candidate.modelId };
      const t0 = this.#now();
      let result: { ok: true; response: GenerateResponse } | { ok: false; error: ProviderError; afterOutput: boolean };
      if (!adapter) {
        result = { ok: false, error: unavailable!, afterOutput: false };
      } else {
        try {
          result = { ok: true, response: await execute(adapter, g) };
        } catch (e) {
          if (e instanceof StreamAbortedAfterOutput) result = { ok: false, error: toProviderError(e.cause, adapter), afterOutput: true };
          else result = { ok: false, error: toProviderError(e, adapter), afterOutput: false };
        }
      }
      const latencyMs = this.#now() - t0;

      if (result.ok) {
        attempts.push({ connectionId: candidate.connection.id, providerId: candidate.connection.providerId, modelId: candidate.modelId, outcome: 'ok', latencyMs });
        let structured: unknown;
        if (gen.outputSchema) {
          const v = validateAgainstSchema(result.response.text, gen.outputSchema);
          if (!v.ok) {
            const error = new ProviderError(`Structured output did not match schema: ${v.error}`, 'policy_violation', { providerId: candidate.connection.providerId });
            await this.#record(ctx, request, 'error', { mode: concrete(candidate), started, attempts, skipped, excluded, selectionReason, candidate, usage: result.response.usage });
            return { kind: 'error', error, connectionId: candidate.connection.id };
          }
          structured = v.value;
        }
        await this.#record(ctx, request, 'ok', { mode: concrete(candidate), started, attempts, skipped, excluded, selectionReason, candidate, usage: result.response.usage });
        const ok: RouteResult = { kind: 'ok', response: result.response, connectionId: candidate.connection.id, providerId: candidate.connection.providerId, modelId: candidate.modelId, mode: concrete(candidate), ...(smart ? { smart } : {}) };
        // The owner's choice did not answer (a rule, a missing ability, or a fallback): say so, with what answered instead.
        if (notice) ok.notice = { ...notice, used: { connectionId: candidate.connection.id, modelId: candidate.modelId } };
        else if (pinned && planned.wanted && (planned.wanted.connectionId !== candidate.connection.id || planned.wanted.modelId !== candidate.modelId)) {
          ok.notice = { reason: 'pin_unavailable', detail: 'The model you chose did not answer, so JARVIS used another one.', wanted: planned.wanted, used: { connectionId: candidate.connection.id, modelId: candidate.modelId } };
        }
        if (gen.outputSchema) ok.structured = structured;
        return ok;
      }

      const { error } = result;
      attempts.push({ connectionId: candidate.connection.id, providerId: candidate.connection.providerId, modelId: candidate.modelId, outcome: error.classification, latencyMs });

      // Same-connection retry: once, for short rate limits / transient provider errors, never after visible output.
      const retryAfter = error.details.retryAfterSeconds;
      const canRetrySame =
        !result.afterOutput &&
        RETRYABLE_SAME_CONNECTION.has(error.classification) &&
        !attempts.some((a, i) => i < attempts.length - 1 && a.connectionId === candidate!.connection.id) &&
        (!request.nonIdempotent || !!request.idempotencyKey) &&
        (retryAfter === undefined || retryAfter <= this.#maxRetryAfter);
      if (canRetrySame) {
        await this.#sleep((retryAfter ?? 1) * 1000);
        continue;
      }

      if (result.afterOutput) {
        await this.#record(ctx, request, 'error', { mode: concrete(candidate), started, attempts, skipped, excluded, selectionReason, candidate });
        return { kind: 'error', error, connectionId: candidate.connection.id };
      }

      const decision = decideFallback({
        mode: concrete(candidate), settings, localOnly, request, failed: candidate, error: error.classification,
        remaining: candidates, attempted, catalog: ctx.catalog,
      });
      if (decision.kind === 'try') {
        skipped.push(...decision.skipped);
        candidate = decision.candidate;
        selectionReason = `fallback from ${attempts.at(-1)!.connectionId} (${error.classification})`;
        continue;
      }
      if (decision.kind === 'pause') {
        skipped.push(...decision.skipped);
        await this.#record(ctx, request, 'pause', { mode: concrete(candidate), started, attempts, skipped, excluded, selectionReason: `exhausted after ${error.classification}` });
        return {
          kind: 'pause', reason: 'no_eligible_connection', options: decision.options, excluded,
          cause: { classification: error.classification, message: error.message, providerId: candidate.connection.providerId, modelId: candidate.modelId },
        };
      }
      await this.#record(ctx, request, 'error', { mode: concrete(candidate), started, attempts, skipped, excluded, selectionReason, candidate });
      return { kind: 'error', error, connectionId: candidate.connection.id };
    }

    const decision = decideFallbackForNothing(mode, settings, localOnly);
    await this.#record(ctx, request, 'pause', { mode: concrete(), started, attempts, skipped, excluded, selectionReason });
    return { kind: 'pause', reason: 'no_eligible_connection', options: decision, excluded };
  }

  /**
   * Everything decided before a provider is called: the effective mode, the eligible candidates in order, the Smart tier plan and
   * what the active model changes. Shared by `generate`/`stream` and `preview`, so what the chip says is what a request does.
   */
  #plan(ctx: RoutingContext, request: RoutingRequest, session: LockedSession | undefined, text: string):
    | { kind: 'conflict'; detail: string }
    | { kind: 'plan'; mode: ModeSetting; localOnly: boolean; settings: ModeSettings; candidates: Candidate[]; excluded: Exclusion[]; skipped: { connectionId: string; reason: string }[]; smart?: ComplexityAssessment; notice?: ActiveNotice; pinned: boolean; blocked: boolean; wanted?: ModelPin; modeOverridden: boolean } {
    const skipped: { connectionId: string; reason: string }[] = [];
    let mode: ModeSetting;
    let localOnly: boolean;
    let modeOverridden = false;
    if (session) {
      mode = session.mode;
      localOnly = session.localOnly;
    } else {
      const resolved = resolveEffectiveMode(ctx.layers, { userAuthorizedPrivacyOverride: ctx.userAuthorizedPrivacyOverride ?? false });
      if (!resolved.ok) return { kind: 'conflict', detail: resolved.detail };
      mode = resolved.effective.mode;
      localOnly = resolved.effective.localOnly;
      modeOverridden = resolved.effective.decidedBy !== 'global';
    }
    const settings = session?.settings ?? ctx.settings;

    const found = mode === 'smart'
      ? this.#allTiers({ ...ctx, settings }, request)
      : this.#tagged({ ...ctx, settings }, mode, request);
    let candidates: Candidate[] = found.candidates;
    const excluded = found.excluded;
    if (session) {
      const allowed = new Set(session.eligibleConnectionIds);
      for (const c of candidates) if (!allowed.has(c.connection.id)) { excluded.push({ connectionId: c.connection.id, reason: 'mode_mismatch' }); }
      candidates = candidates.filter((c) => allowed.has(c.connection.id));
    }

    // The active model: a pin from the owner's one setting, or (for old callers) one a locked session carries.
    const active: ActiveChoice | undefined = ctx.active ?? (session?.pin ? { mode: session.mode, pin: session.pin } : undefined);
    const strict = (!!session?.pin && !ctx.active) || isStrictPurpose(request.purpose, this.#strictPurposes);
    const applied = applyActive({ active, modeOverridden, localOnly, candidates, excluded, connections: ctx.connections, request, strict });
    for (const c of candidates) if (applied.pinned && !applied.candidates.some((x) => x.connection.id === c.connection.id)) skipped.push({ connectionId: c.connection.id, reason: 'not_pinned' });
    candidates = applied.candidates;

    // Smart (ADR-0009): order the tiers for this request. A pin that was honoured bypasses it.
    let smart: ComplexityAssessment | undefined;
    if (mode === 'smart' && !applied.pinned && !applied.blocked) {
      smart = assessComplexity({ text, requiredCapabilities: request.requiredCapabilities });
      const has = (m: AiMode) => candidates.some((c) => c.mode === m);
      const plan = smartPlan({ level: smart.level, online: ctx.online ?? true, available: { local: has('local'), free: has('free'), paid: has('paid') } });
      for (const c of candidates) if (!plan.includes(c.mode!)) skipped.push({ connectionId: c.connection.id, reason: `smart_${smart.level}_skips_${c.mode}` });
      candidates = plan.flatMap((tier) => candidates.filter((c) => c.mode === tier));
    }
    return { kind: 'plan', mode, localOnly, settings, candidates, excluded, skipped, ...(smart ? { smart } : {}), ...(applied.notice ? { notice: applied.notice } : {}), pinned: applied.pinned, blocked: applied.blocked, ...(active?.pin ? { wanted: active.pin } : {}), modeOverridden };
  }

  /**
   * A dry run of the selection, without calling a provider: what would answer this request, how big its memory is, and whether a rule
   * (local-only, the workspace's mode, a budget) is the reason it is not the owner's own choice. The chip and the chat use it.
   */
  async preview(ctx: RoutingContext, request: RoutingRequest, opts: { text?: string } = {}): Promise<RoutePreview> {
    const planned = this.#plan(ctx, request, undefined, opts.text ?? '');
    const globalMode = ctx.layers.global.mode;
    if (planned.kind === 'conflict') return { pinned: false, here: null, effectiveMode: globalMode, localOnly: false, blocked: 'policy_conflict', detail: planned.detail };
    const { candidates, notice } = planned;
    const here = explainHere({ globalMode, effectiveMode: planned.mode, localOnly: planned.localOnly, notice });
    const base = { pinned: planned.pinned, here, effectiveMode: planned.mode, localOnly: planned.localOnly, ...(notice ? { notice } : {}) };
    const first = candidates[0];
    if (!first) return { ...base, blocked: planned.blocked ? 'pin_unavailable' : 'none' };
    const windowOf = (c: Candidate) => c.connection.models.find((m) => m.modelId === c.modelId)?.contextWindow ?? 0;
    const selected = { connectionId: first.connection.id, providerId: first.connection.providerId, modelId: first.modelId, contextWindow: windowOf(first), mode: first.mode ?? (planned.mode === 'smart' ? 'local' : planned.mode), label: first.connection.label };
    const minContextWindow = Math.min(...candidates.map(windowOf).filter((w) => w > 0), Infinity);
    let blocked: RoutePreview['blocked'];
    if (first.connection.billing === 'paid' && this.budget) {
      const check = await this.budget.check({ request, connection: first.connection, modelId: first.modelId });
      if (!check.allow) blocked = 'budget_paused';
    }
    return { ...base, selected, ...(Number.isFinite(minContextWindow) ? { minContextWindow } : {}), ...(blocked ? { blocked } : {}) };
  }

  /** Candidates for one concrete mode, tagged with it. */
  #tagged(ctx: RoutingContext, mode: AiMode, request: RoutingRequest) {
    const r = this.#eligible(ctx, mode, request);
    return { candidates: r.candidates.map((c) => ({ ...c, mode })), excluded: r.excluded };
  }

  /** Smart: every tier's candidates, each judged by its own mode's rules. */
  #allTiers(ctx: RoutingContext, request: RoutingRequest) {
    const parts = AI_MODES.map((m) => this.#tagged(ctx, m, request));
    const candidates = parts.flatMap((p) => p.candidates);
    const kept = new Set(candidates.map((c) => c.connection.id));
    // A connection excluded by one mode but eligible in another is not "excluded".
    const excluded = parts.flatMap((p) => p.excluded).filter((e, i, all) => !kept.has(e.connectionId) && all.findIndex((x) => x.connectionId === e.connectionId) === i);
    return { candidates, excluded };
  }

  #eligible(ctx: RoutingContext, mode: AiMode, request: RoutingRequest) {
    return findEligibleConnections({
      mode, settings: ctx.settings, request, connections: ctx.connections,
      ...(ctx.workspacePolicy ? { workspacePolicy: ctx.workspacePolicy } : {}),
    });
  }

  async #record(
    _ctx: RoutingContext,
    request: RoutingRequest,
    outcome: RoutingRecord['outcome'],
    d: { mode: AiMode; started: number; attempts: RoutingAttempt[]; skipped: RoutingRecord['skipped']; excluded: Exclusion[]; selectionReason: string; candidate?: Candidate; usage?: Usage },
  ): Promise<void> {
    const rec: RoutingRecord = {
      requestId: request.requestId,
      userId: request.userId,
      workspaceId: request.workspaceId,
      mode: d.mode,
      outcome,
      latencyMs: this.#now() - d.started,
      attempts: d.attempts,
      skipped: d.skipped,
      excluded: d.excluded,
      selectionReason: d.selectionReason,
      recordedAt: new Date(this.#now()).toISOString(),
    };
    if (d.candidate) {
      rec.connectionId = d.candidate.connection.id;
      rec.providerId = d.candidate.connection.providerId;
      rec.modelId = d.candidate.modelId;
    }
    if (d.usage) rec.usage = d.usage;
    await this.#recorder.record(rec);
  }
}

// ---------- Helpers ----------

class StreamAbortedAfterOutput extends Error {
  override readonly cause: unknown;
  constructor(cause: unknown) {
    super('stream aborted after output');
    this.cause = cause;
  }
}

function toProviderError(e: unknown, adapter: ProviderAdapter): ProviderError {
  if (e instanceof ProviderError) return e;
  const classification = adapter.classifyError(e);
  return new ProviderError(e instanceof Error ? e.message : String(e), classification, { providerId: adapter.providerId });
}

/** Pause options when there was nothing to try at all (mirrors fallback.ts). */
function lastUserText(gen: GenerateRequest): string {
  for (let i = gen.messages.length - 1; i >= 0; i--) {
    const m = gen.messages[i]!;
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    return m.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ');
  }
  return '';
}

function decideFallbackForNothing(mode: ModeSetting, settings: ModeSettings, localOnly: boolean): PauseOption[] {
  const options: PauseOption[] = ['wait'];
  if (mode === 'free' && !localOnly) options.push('switch_task_to_local', 'switch_task_to_paid');
  if (mode === 'paid') options.push('switch_task_to_local', 'switch_task_to_free');
  if (mode === 'local' && !localOnly && settings.localEscalation === 'ask_per_request') options.push('escalate_this_request');
  return options;
}
