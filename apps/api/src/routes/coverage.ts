/**
 * Capability coverage (spec 5.8.2). Reports, for the owner's current mode, which
 * features are available / gated / disabled, for the UI's "N of M available"
 * and the greyed-out, explained controls. Capabilities come from the models of
 * the connections eligible in the current mode.
 */
import type { Capability, ProviderConnection } from '@jarvis/contracts';
import { computeCoverage, withFeatures } from '@jarvis/capability';
import type { App } from '../http.ts';
import type { Services } from '../services.ts';
import { capabilityRows } from '../features.ts';
import { ownerId } from './settings.ts';

export function eligibleForMode(c: ProviderConnection, mode: string): boolean {
  if (!c.enabled) return false;
  if (mode === 'smart') return true; // Smart spans every tier (ADR-0009)
  const isLocal = c.connectionType === 'local_endpoint';
  if (mode === 'local') return isLocal;
  if (mode === 'free') return c.billing === 'free' && !isLocal;
  if (mode === 'paid') return c.billing === 'paid' && !isLocal;
  return false;
}

export function registerCoverage(app: App, s: Services): void {
  app.get('/api/v1/ai/coverage', async () => {
    const uid = await ownerId(s);
    const settings = await s.store.aiSettings(uid);
    const mode = settings.globalMode;
    const connections = await s.store.connections(uid);

    const caps = new Set<Capability>();
    const hasVoiceStack = s.voiceProbe ? await s.voiceProbe() : (s.environment?.voiceReady ?? false);
    for (const c of connections) {
      if (!eligibleForMode(c, mode)) continue;
      for (const m of c.models) for (const cap of m.capabilities) caps.add(cap as Capability);
    }

    const coverage = computeCoverage({
      // Smart is never "Local Mode" for gating: missing capabilities are simply unavailable.
      mode: mode === 'smart' ? 'free' : mode,
      online: s.environment?.online ?? true,
      availableCapabilities: caps,
      hasVoiceStack,
      ready: s.environment?.ready ?? {},
    }, withFeatures(capabilityRows()));

    const available = coverage.filter((c) => c.status === 'available').length;
    return { mode, available, total: coverage.length, features: coverage };
  });
}
