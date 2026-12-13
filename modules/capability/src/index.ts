/**
 * Local Mode capability gating (spec 5.8.2). Computes, for each JARVIS feature,
 * whether it is available / gated / disabled given the effective AI mode and the
 * capabilities the eligible connections actually provide. In Local Mode the core
 * features stay available; features needing a capability no connected local
 * model has are gated with a reason and a hint, never silently sent to the cloud.
 */
import type { AiMode, Capability } from '@jarvis/contracts';

export type FeatureStatus = 'available' | 'gated' | 'disabled';

export interface CoverageInput {
  mode: AiMode;
  online: boolean;
  /** Capabilities offered by at least one eligible connection in the current mode. */
  availableCapabilities: ReadonlySet<Capability>;
  /** A local STT + TTS stack is connected (spec Module 04). */
  hasVoiceStack: boolean;
  /** Other runtime facts a feature can require (see the 'ready' requirement), by key; a missing key means not ready. */
  ready?: Readonly<Record<string, boolean>>;
}

export interface FeatureCoverage {
  id: string;
  label: string;
  core: boolean;
  status: FeatureStatus;
  /** Set for gated/disabled; a short reason for the user. */
  reason?: string;
  /** Set for gated: what the user could connect to enable it. */
  enabledBy?: string;
  /** Available but of reduced quality (e.g. local-model grading). */
  qualityFlagged?: boolean;
}

type Requirement =
  | { kind: 'none' }
  | { kind: 'capability'; capability: Capability; label: string }
  | { kind: 'voice' }
  // A runtime fact supplied by a feature plug-in (input.ready[key]), with its own words for the gate.
  | { kind: 'ready'; key: string; reason: string; enabledBy: string }
  | { kind: 'online' }
  // Online AND a capable model.
  | { kind: 'online_and'; capability: Capability; label: string };

export interface FeatureDef {
  id: string;
  label: string;
  core: boolean;
  requirement: Requirement;
  /** 'local_only' features are disabled whenever the mode is local (e.g. cloud voice is the inverse). */
  cloudOnly?: boolean;
  /** Available-but-flagged in Local Mode (reduced quality rather than gated). */
  qualityFlagInLocal?: boolean;
}

export const FEATURES: readonly FeatureDef[] = [
  { id: 'chat', label: 'Text chat', core: true, requirement: { kind: 'capability', capability: 'text', label: 'a local chat model' } },
  { id: 'memory', label: 'Memory', core: true, requirement: { kind: 'capability', capability: 'embeddings', label: 'a local embedding model' } },
  { id: 'tasks', label: 'Tasks & reminders', core: true, requirement: { kind: 'capability', capability: 'text', label: 'a local chat model' } },
  { id: 'conversation_history', label: 'Conversation history & search', core: true, requirement: { kind: 'none' } },
  { id: 'files', label: 'File upload, parsing & search', core: true, requirement: { kind: 'capability', capability: 'embeddings', label: 'a local embedding model' } },
  { id: 'scheduler', label: 'Scheduler & workflows', core: true, requirement: { kind: 'none' } },
  { id: 'voice', label: 'Voice (local speech)', core: true, requirement: { kind: 'voice' } },
  { id: 'image_understanding', label: 'Image understanding', core: false, requirement: { kind: 'capability', capability: 'vision', label: 'a local vision model' } },
  { id: 'research', label: 'Large-context research', core: false, requirement: { kind: 'online_and', capability: 'reasoning', label: 'a reasoning model' } },
  { id: 'web_research', label: 'Web research', core: false, requirement: { kind: 'online' } },
  { id: 'dev_workforce', label: 'Development workforce', core: false, requirement: { kind: 'capability', capability: 'tool_calling', label: 'a local coding model with tool use' } },
  { id: 'integrations', label: 'External integrations', core: false, requirement: { kind: 'online' } },
  { id: 'cloud_voice', label: 'Cloud speech-to-speech voice', core: false, requirement: { kind: 'none' }, cloudOnly: true },
];

/** A row a feature plug-in adds; `after` names the row it follows (default: the end of the list). */
export type ExtraFeatureDef = FeatureDef & { after?: string };

/** The core rows with the plug-ins' rows inserted where they ask to be. */
export function withFeatures(extra: readonly ExtraFeatureDef[], base: readonly FeatureDef[] = FEATURES): FeatureDef[] {
  const out: FeatureDef[] = [...base];
  for (const { after, ...def } of extra) {
    const at = after ? out.findIndex((f) => f.id === after) : -1;
    if (at >= 0) out.splice(at + 1, 0, def); else out.push(def);
  }
  return out;
}

export function computeCoverage(input: CoverageInput, features: readonly FeatureDef[] = FEATURES): FeatureCoverage[] {
  return features.map((f) => evaluate(f, input));
}

export function featureStatus(coverage: readonly FeatureCoverage[], id: string): FeatureCoverage {
  const f = coverage.find((c) => c.id === id);
  if (!f) throw new Error(`unknown feature: ${id}`);
  return f;
}

function evaluate(f: FeatureDef, input: CoverageInput): FeatureCoverage {
  const base: FeatureCoverage = { id: f.id, label: f.label, core: f.core, status: 'available' };

  // Cloud-only features are disabled in Local Mode by definition.
  if (f.cloudOnly) {
    if (input.mode === 'local') return { ...base, status: 'disabled', reason: 'Not available in Local Mode; it would send audio to a cloud service.' };
    return base;
  }

  const req = f.requirement;
  const has = (c: Capability) => input.availableCapabilities.has(c);

  const gate = (reason: string, enabledBy?: string): FeatureCoverage => ({
    ...base,
    // Outside Local Mode a missing capability means no eligible model at all → disabled; in Local Mode it's gated (connect a model).
    status: input.mode === 'local' ? 'gated' : 'disabled',
    reason,
    ...(enabledBy ? { enabledBy } : {}),
  });

  let result: FeatureCoverage;
  switch (req.kind) {
    case 'none':
      result = base;
      break;
    case 'capability':
      result = has(req.capability) ? base : gate(`Needs ${req.label}, which isn't available.`, req.label);
      break;
    case 'voice':
      result = input.hasVoiceStack ? base : gate('Needs a local speech-to-text and text-to-speech model.', 'a local voice stack');
      break;
    case 'ready':
      result = input.ready?.[req.key] ? base : gate(req.reason, req.enabledBy);
      break;
    case 'online':
      result = input.online ? base : { ...base, status: 'disabled', reason: 'Requires an internet connection; currently offline.' };
      break;
    case 'online_and':
      if (!input.online) result = { ...base, status: 'disabled', reason: 'Requires an internet connection; currently offline.' };
      else result = has(req.capability) ? base : gate(`Needs ${req.label}, which isn't available.`, req.label);
      break;
  }

  if (result.status === 'available' && f.qualityFlagInLocal) {
    result = { ...result, qualityFlagged: input.mode === 'local' };
  } else if (result.status === 'available') {
    result = { ...result, qualityFlagged: false };
  }
  return result;
}
