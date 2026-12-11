/**
 * Model picker (spec 5.2 "control over model choice"): every model the owner can use, with the kind it belongs to. A connection
 * appears under each mode it is eligible in (the same rule coverage and routing use), so the UI can group them and never offer a
 * model outside a mode. With a workspace, each row also says whether the model may be used there (a local-only workspace, its own
 * mode, an allow-list), so the picker can show the rule instead of letting the owner pick something that will not apply.
 */
import { resolveEffectiveMode } from '@jarvis/ai-provider-manager';
import { LOCAL_LOCALITIES, type AiMode } from '@jarvis/contracts';
import { friendlyModelName } from '../model-label.ts';
import type { App } from '../http.ts';
import type { Services } from '../services.ts';
import { eligibleForMode } from './coverage.ts';
import { ownerId } from './settings.ts';

const MODES: readonly AiMode[] = ['local', 'free', 'paid'];
/** Only models that can hold a chat (the same capabilities the chat route requires). */
const CHAT = ['text', 'streaming'] as const;

export function registerModels(app: App, s: Services): void {
  app.get('/api/v1/ai/models', async (ctx) => {
    const uid = await ownerId(s);
    const workspaceId = ctx.query.get('workspaceId') ?? undefined;
    const [settings, connections] = await Promise.all([s.store.aiSettings(uid), s.store.connections(uid)]);
    const routing = workspaceId ? await s.store.routingContext(uid, workspaceId) : undefined;
    const resolved = routing ? resolveEffectiveMode(routing.layers) : undefined;
    const effective = resolved?.ok ? resolved.effective : undefined;
    const models = MODES.flatMap((mode) =>
      connections
        .filter((c) => eligibleForMode(c, mode))
        .flatMap((c) => c.models.filter((m) => CHAT.every((cap) => m.capabilities.includes(cap))).map((m) => {
          const isLocal = LOCAL_LOCALITIES.includes(c.locality) && c.connectionType === 'local_endpoint';
          let allowedHere: { ok: boolean; reason?: string } = { ok: true };
          if (effective) {
            if (effective.localOnly && !isLocal) allowedHere = { ok: false, reason: 'local_only' };
            else if (effective.decidedBy !== 'global' && effective.mode !== 'smart' && effective.mode !== mode) allowedHere = { ok: false, reason: 'workspace_mode' };
            else if (routing?.workspacePolicy?.allowedProviderIds && !isLocal && !routing.workspacePolicy.allowedProviderIds.includes(c.providerId)) allowedHere = { ok: false, reason: 'provider_not_allowed' };
          }
          return {
            mode, connectionId: c.id, providerId: c.providerId, label: c.label, modelId: m.modelId, capabilities: m.capabilities,
            displayName: friendlyModelName(m.modelId), contextWindow: m.contextWindow,
            healthy: c.healthy && !c.quotaExhausted, usable: c.enabled && c.healthy && !c.quotaExhausted, allowedHere,
          };
        })),
    );
    return { defaultMode: settings.globalMode, models };
  });
}
