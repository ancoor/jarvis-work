import { MODE_SETTINGS } from '@jarvis/contracts';
import { expect, HttpError, requireString, type App } from '../http.ts';
import type { Services } from '../services.ts';

export async function ownerId(s: Services): Promise<string> {
  const o = await s.store.owner();
  if (!o) throw new HttpError(409, 'setup_required', 'Create the owner first (POST /api/v1/setup)');
  return o.id;
}

export function registerSettings(app: App, s: Services): void {
  app.post('/api/v1/setup', async (ctx, res) => {
    if (await s.store.owner()) throw new HttpError(409, 'already_setup');
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const owner = await s.store.createOwner({ displayName: requireString(b['displayName'], 'displayName'), ...(typeof b['timeZone'] === 'string' ? { timeZone: b['timeZone'] } : {}) });
    res.status(201);
    return owner;
  });

  app.get('/api/v1/me', async () => {
    const o = await s.store.owner();
    if (!o) throw new HttpError(409, 'setup_required');
    return o;
  });

  app.get('/api/v1/ai/settings', async () => s.store.aiSettings(await ownerId(s)));

  app.patch('/api/v1/ai/settings', async (ctx) => {
    const uid = await ownerId(s);
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const patch: Parameters<typeof s.store.updateAiSettings>[1] = {};
    let newMode: (typeof MODE_SETTINGS)[number] | undefined;
    if (b['globalMode'] !== undefined) {
      expect(typeof b['globalMode'] === 'string' && (MODE_SETTINGS as readonly string[]).includes(b['globalMode']), `globalMode must be one of ${MODE_SETTINGS.join(', ')}`);
      newMode = b['globalMode'] as (typeof MODE_SETTINGS)[number];
    }
    if (b['localFallbackInFree'] !== undefined) { expect(typeof b['localFallbackInFree'] === 'boolean', 'localFallbackInFree must be boolean'); patch.localFallbackInFree = b['localFallbackInFree'] as boolean; }
    if (b['localEscalation'] !== undefined) { expect(b['localEscalation'] === 'off' || b['localEscalation'] === 'ask_per_request', 'localEscalation must be off|ask_per_request'); patch.localEscalation = b['localEscalation'] as 'off' | 'ask_per_request'; }
    if (b['budgetLimits'] !== undefined) { expect(typeof b['budgetLimits'] === 'object' && b['budgetLimits'] !== null, 'budgetLimits must be an object'); patch.budgetLimits = b['budgetLimits'] as Record<string, unknown>; }
    // The old way to change the mode is kept as an alias of the one active model: it sets the mode and clears any chosen model.
    if (newMode) await s.store.setActive(uid, { mode: newMode, pin: null });
    if (Object.keys(patch).length > 0) await s.store.updateAiSettings(uid, patch);
    return s.store.aiSettings(uid);
  });
}
