/**
 * The owner's one active model (docs/architecture/active-model.md section 4).
 *   GET /api/v1/ai/active?workspaceId=   what is chosen, how it is doing, and (with a workspace) what answers HERE
 *   PUT /api/v1/ai/active                {mode, pin: {connectionId, modelId} | null}
 * Everything that calls a model follows this one setting; privacy, workspace, budget and assignment rules still win.
 */
import { MODE_SETTINGS, type ModeSetting, type ProviderConnection } from '@jarvis/contracts';
import type { ActiveReason } from '@jarvis/ai-provider-manager';
import { aiFor } from '../ai-call.ts';
import { purposeTable } from '../features.ts';
import { expect, HttpError, type App } from '../http.ts';
import { choiceLabel, friendlyModelName, MODE_LABEL } from '../model-label.ts';
import type { Services } from '../services.ts';
import { eligibleForMode } from './coverage.ts';
import { ownerId } from './settings.ts';

export type ActiveState = 'ok' | 'unhealthy' | 'missing' | 'budget_paused' | 'none';

const HERE_NOTE: Partial<Record<ActiveReason, (mode: ModeSetting) => string>> = {
  local_only: () => 'Using your local model here',
  workspace_mode: (m) => `This workspace uses ${MODE_LABEL[m].toLowerCase()}`,
  provider_not_allowed: () => 'This workspace only allows some providers',
  assigned: () => 'A connection you set aside for this work is used here',
};

/** Only chat-capable models can be the active model (the same capabilities the chat route requires). */
export const chatCapable = (c: ProviderConnection) => c.models.filter((m) => m.capabilities.includes('text') && m.capabilities.includes('streaming'));

export async function activeView(s: Services, uid: string, workspaceId?: string) {
  const [settings, connections] = await Promise.all([s.store.aiSettings(uid), s.store.connections(uid)]);
  const mode = settings.globalMode;
  const hasPin = !!(settings.activeConnectionId && settings.activeModelId);
  const conn = hasPin ? connections.find((c) => c.id === settings.activeConnectionId) : undefined;
  const missing = !!settings.activeModelId && !(conn && conn.models.some((m) => m.modelId === settings.activeModelId));
  const pin = hasPin && !missing ? { connectionId: settings.activeConnectionId!, modelId: settings.activeModelId! } : null;

  // What would answer a chat message in this workspace (or the first one), asked of the router so the chip never disagrees with a chat.
  const who = { userId: uid, ...(workspaceId ? { workspaceId } : {}) };
  const preview = await aiFor(s).previewFor('chat', who, {});
  let state: ActiveState = 'ok';
  if (missing) state = 'missing';
  else if (preview.blocked === 'budget_paused') state = 'budget_paused';
  else if (pin && conn && (!conn.healthy || conn.quotaExhausted || !conn.enabled)) state = 'unhealthy';
  else if (!preview.selected) state = 'none';

  const label = choiceLabel({ mode, ...(pin ? { modelId: pin.modelId } : {}) });
  let effective: { mode: ModeSetting; modelId: string | null; label: string; here: ActiveReason | null; note: string | null } | undefined;
  if (workspaceId) {
    const here = preview.here;
    const sel = preview.selected;
    const effLabel = here === 'local_only' ? 'Your local model here' : preview.pinned && sel ? choiceLabel({ mode: sel.mode, modelId: sel.modelId }) : MODE_LABEL[preview.effectiveMode];
    effective = {
      mode: preview.effectiveMode, modelId: sel?.modelId ?? null, label: effLabel, here,
      note: here ? (HERE_NOTE[here]?.(preview.effectiveMode) ?? preview.notice?.detail ?? null) : null,
    };
  }

  // Connections the owner set aside for particular work keep beating the choice; Settings lists them.
  const purposes = purposeTable();
  const assignments = connections
    .filter((c) => c.enabled && c.assignment && ((c.assignment.purposes?.length ?? 0) > 0 || (c.assignment.workspaceIds?.length ?? 0) > 0))
    .map((c) => ({ connectionId: c.id, label: c.label, purposes: (c.assignment!.purposes ?? []).map((id) => ({ id, label: purposes[id]?.label ?? id })), workspaceIds: [...(c.assignment!.workspaceIds ?? [])] }));

  return {
    mode, pin, rev: settings.activeRev, state, label,
    ...(pin ? { modelName: friendlyModelName(pin.modelId) } : {}),
    ...(preview.notice && !preview.notice.used ? { notice: preview.notice.detail } : {}),
    ...(effective ? { effective } : {}),
    assignments,
  };
}

export function registerActive(app: App, s: Services): void {
  app.get('/api/v1/ai/active', async (ctx) => {
    const uid = await ownerId(s);
    const workspaceId = ctx.query.get('workspaceId') ?? undefined;
    if (workspaceId && !(await s.store.workspace(uid, workspaceId))) throw new HttpError(404, 'workspace_not_found');
    return activeView(s, uid, workspaceId);
  });

  app.put('/api/v1/ai/active', async (ctx) => {
    const uid = await ownerId(s);
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const mode = b['mode'];
    expect(typeof mode === 'string' && (MODE_SETTINGS as readonly string[]).includes(mode), `mode must be one of ${MODE_SETTINGS.join(', ')}`);
    const raw = b['pin'];
    expect(raw === undefined || raw === null || (typeof raw === 'object' && typeof (raw as Record<string, unknown>)['connectionId'] === 'string' && typeof (raw as Record<string, unknown>)['modelId'] === 'string'), 'pin must be null or {connectionId, modelId}');
    let pin: { connectionId: string; modelId: string } | null = null;
    if (raw) {
      const p = raw as { connectionId: string; modelId: string };
      if (mode === 'smart') throw new HttpError(400, 'invalid_request', 'Smart chooses the model for you, so it cannot be combined with one model.');
      const c = (await s.store.connections(uid)).find((x) => x.id === p.connectionId);
      if (!c || !c.enabled || c.connectionType === 'developer_tool') throw new HttpError(409, 'not_eligible', 'That connection is not available.');
      if (!eligibleForMode(c, mode as string)) throw new HttpError(409, 'not_eligible', 'That model does not belong to the chosen kind of model.');
      if (!chatCapable(c).some((m) => m.modelId === p.modelId)) throw new HttpError(409, 'not_eligible', 'That connection does not offer that model for chat.');
      pin = { connectionId: p.connectionId, modelId: p.modelId };
    }
    await s.store.setActive(uid, { mode: mode as ModeSetting, pin });
    const workspaceId = ctx.query.get('workspaceId') ?? undefined;
    return activeView(s, uid, workspaceId);
  });
}
