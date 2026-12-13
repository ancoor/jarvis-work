import type { ModePolicyLayers, ModeSetting } from '@jarvis/contracts';

export interface EffectiveMode {
  mode: ModeSetting;
  localOnly: boolean;
  /** Which layer decided the mode. */
  decidedBy: 'task' | 'project' | 'workspace' | 'global';
}

export type ResolveModeResult =
  | { ok: true; effective: EffectiveMode }
  | { ok: false; reason: 'privacy_policy_conflict'; detail: string };

/**
 * Spec 5.9: precedence task > project > workspace > global.
 * A stricter privacy policy (localOnly) set at any broader level can never be
 * weakened by a narrower override unless the user explicitly authorized it.
 */
export function resolveEffectiveMode(
  layers: ModePolicyLayers,
  options: { userAuthorizedPrivacyOverride?: boolean } = {},
): ResolveModeResult {
  const ordered = [
    ['task', layers.task],
    ['project', layers.project],
    ['workspace', layers.workspace],
    ['global', layers.global],
  ] as const;

  let mode: ModeSetting = layers.global.mode;
  let decidedBy: EffectiveMode['decidedBy'] = 'global';
  for (const [name, layer] of ordered) {
    if (layer?.mode) {
      mode = layer.mode;
      decidedBy = name;
      break;
    }
  }

  const localOnly = ordered.some(([, layer]) => layer?.localOnly === true);

  // Smart already includes local: a local-only scope narrows it, no conflict.
  if (localOnly && mode === 'smart') return { ok: true, effective: { mode: 'local', localOnly, decidedBy } };
  if (localOnly && mode !== 'local') {
    if (options.userAuthorizedPrivacyOverride) {
      return { ok: true, effective: { mode, localOnly: false, decidedBy } };
    }
    return {
      ok: false,
      reason: 'privacy_policy_conflict',
      detail: `A local-only privacy policy applies, but the ${decidedBy}-level mode is "${mode}". Explicit user authorization is required.`,
    };
  }

  return { ok: true, effective: { mode, localOnly, decidedBy } };
}
