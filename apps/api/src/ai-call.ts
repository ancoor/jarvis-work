/**
 * The one way the API calls a model (docs/architecture/active-model.md). Every feature (chat, notes, research,
 * inbox triage, reviews, memory, summaries, and any feature plug-in) asks for a PURPOSE; this module loads the routing context
 * (which carries the owner's active model), states what the purpose needs, calls the router, and hands back the result with a notice
 * when the owner's choice did not answer. `router.generate(` and `router.stream(` appear nowhere else in the API (a test checks).
 * Feature plug-ins add their own purposes (see features.ts); the table they build is passed to createAiCaller.
 */
import { randomUUID } from 'node:crypto';
import type { Capability, GenerateRequest, StreamEvent } from '@jarvis/contracts';
import type { ActiveNotice, RoutePreview, RouteResult, Router } from '@jarvis/ai-provider-manager';
import type { Store } from './services.ts';
import type { FeaturePurpose } from './features.list.ts';

/** One purpose: what it needs from a model, how the owner sees it, and whether a chosen model that cannot answer pauses (chat-like) instead of falling back. */
export interface PurposeDef {
  capabilities: readonly Capability[];
  /** The purpose in the owner's words, for notices and Settings ("Research uses ..."). */
  label: string;
  strict?: boolean;
}
export type PurposeTable = Readonly<Record<string, PurposeDef>>;

/** The purposes of the core product. Features add theirs (Feature.purposes). */
export const CORE_PURPOSES = {
  chat: { capabilities: ['text', 'streaming'], label: 'Chat', strict: true },
  research: { capabilities: ['text'], label: 'Research' },
  inbox_triage: { capabilities: ['text'], label: 'Finding tasks in messages' },
  code_review: { capabilities: ['text'], label: 'Code review' },
  security_review: { capabilities: ['text'], label: 'Security review' },
  tasks: { capabilities: ['text'], label: 'Tasks' },
  memory: { capabilities: ['text', 'structured_output'], label: 'Memory' },
  summary: { capabilities: ['text'], label: 'Summaries' },
} as const satisfies Record<string, PurposeDef>;

export type CorePurpose = keyof typeof CORE_PURPOSES;
export type Purpose = CorePurpose | FeaturePurpose;

/** The core purposes' needs (kept for callers that only know the core). */
export const PURPOSE_NEEDS = CORE_PURPOSES;
export const PURPOSES = Object.keys(CORE_PURPOSES) as CorePurpose[];

export interface GenerateOptions {
  /** The request carries images: the model must be able to see them. */
  images?: boolean;
  /** Stream text as it arrives (chat). Without it the call is one answer. */
  onEvent?: (e: StreamEvent) => void;
  /** Use Auto inside the mode for this one call, ignoring the pinned model (the owner chose "just this message"). */
  ignorePin?: boolean;
  /** A Private chat: stays on this computer whatever the active model is. */
  privateChat?: boolean;
  /** Replaces the purpose's usual capabilities (a tool turn is plain text). */
  capabilities?: readonly Capability[];
  minContextWindow?: number;
  requestId?: string;
}

export interface Who {
  userId: string;
  /** Defaults to the owner's first workspace. */
  workspaceId?: string;
}

export type GenerateInput = Omit<GenerateRequest, 'modelId'> & { modelId?: string };
export type GenerateFor = (purpose: Purpose, who: Who, gen: GenerateInput, opts?: GenerateOptions) => Promise<RouteResult>;

export interface AiCallDeps {
  router: Router;
  store: Pick<Store, 'routingContext' | 'workspaces'>;
  /** Smart sends everything local when the computer is offline. */
  online?: () => boolean | undefined;
  /** Every purpose this process knows (core plus the features'). Defaults to the core ones. */
  purposes?: PurposeTable;
  /** Called (never awaited) for a notice or pause from a background purpose, so the owner can be told. */
  onNotice?: (info: { userId: string; purpose: Purpose; notice: ActiveNotice }) => void;
}

export type PreviewFor = (purpose: Purpose, who: Who, opts?: GenerateOptions & { text?: string }) => Promise<RoutePreview>;

/** The same selection a call would make, without calling anyone: the chip, the chat's memory size and switch detection use it. */
export interface AiCaller { generateFor: GenerateFor; previewFor: PreviewFor }

export function createAiCaller(deps: AiCallDeps): AiCaller {
  const purposes: PurposeTable = deps.purposes ?? CORE_PURPOSES;
  /** Everything a call or a preview needs, built in one place so they can never disagree. */
  async function prepare(purpose: Purpose, who: Who, opts: GenerateOptions) {
    const workspaceId = who.workspaceId ?? (await deps.store.workspaces(who.userId))[0]?.id;
    if (!workspaceId) return undefined;
    const base = await deps.store.routingContext(who.userId, workspaceId, opts.privateChat ? { privateChat: true } : {});
    const online = deps.online?.();
    const { active: _pin, ...withoutPin } = base;
    const ctx = { ...(opts.ignorePin ? withoutPin : base), ...(online !== undefined ? { online } : {}) };
    const capabilities = [...(opts.capabilities ?? purposes[purpose]?.capabilities ?? ['text']), ...(opts.images ? (['vision'] as const) : [])];
    const request = {
      requestId: opts.requestId ?? randomUUID(), userId: who.userId, workspaceId, purpose,
      requiredCapabilities: [...new Set(capabilities)],
      ...(opts.minContextWindow ? { minContextWindow: opts.minContextWindow } : {}),
    };
    return { ctx, request };
  }
  const previewFor: PreviewFor = async (purpose, who, opts = {}) => {
    const p = await prepare(purpose, who, opts);
    if (!p) return { pinned: false, here: null, effectiveMode: 'free', localOnly: false, blocked: 'none' };
    return deps.router.preview(p.ctx, p.request, { text: opts.text ?? '' });
  };
  const generateFor: GenerateFor = async (purpose, who, gen, opts = {}) => {
    const p = await prepare(purpose, who, opts);
    if (!p) return { kind: 'policy_conflict', detail: 'Create a workspace first.' };
    const { ctx, request } = p;
    const full: GenerateRequest = { ...gen, modelId: gen.modelId ?? '' };
    const result = opts.onEvent ? await deps.router.stream(ctx, request, full, opts.onEvent) : await deps.router.generate(ctx, request, full);
    // Background work cannot ask, so a changed model or a spending pause is told to the owner afterwards (chat tells its own).
    if (!purposes[purpose]?.strict) {
      const notice = result.kind === 'ok' || result.kind === 'pause' ? result.notice : undefined;
      if (notice && notice.reason !== 'assigned' && notice.reason !== 'local_only' && notice.reason !== 'workspace_mode' && notice.reason !== 'provider_not_allowed') {
        try { deps.onNotice?.({ userId: who.userId, purpose, notice }); } catch { /* a notice must never break the work */ }
      }
    }
    return result;
  };
  return { generateFor, previewFor };
}

/** Kept for callers that only generate. */
export const createGenerateFor = (deps: AiCallDeps): GenerateFor => createAiCaller(deps).generateFor;

/** Background callers want text or nothing: no answer means the feature simply does not run. */
export async function textFor(generateFor: GenerateFor, purpose: Purpose, who: Who, gen: GenerateInput): Promise<{ text: string; modelId: string } | undefined> {
  const r = await generateFor(purpose, who, gen);
  return r.kind === 'ok' ? { text: r.response.text, modelId: r.modelId } : undefined;
}

const built = new WeakMap<object, AiCaller>();
/** The caller for these services: the injected one, or one built from the router and store (tests build Services by hand). */
export function aiFor(s: { ai?: AiCaller | undefined; router: Router; store: Store; environment?: { online?: boolean } | undefined }): AiCaller {
  if (s.ai) return s.ai;
  let c = built.get(s);
  if (!c) { c = createAiCaller({ router: s.router, store: s.store, online: () => s.environment?.online ?? true }); built.set(s, c); }
  return c;
}
