/**
 * Morning brief (Phase 5, P5-10, spec Module 18): one read-only page of what needs you today,
 * assembled from tasks, the calendar, waiting approvals and whatever feature plug-ins add (features.ts). No model is
 * involved, so it is instant, works offline for the local parts and cannot be talked into
 * anything by an email or an event title. Each section fails on its own.
 */
import type { App } from '../http.ts';
import type { Services } from '../services.ts';
import { briefSections } from '../features.ts';
import { ownerId } from './settings.ts';

type Section<T> = { status: 'ok'; data: T } | { status: 'unavailable'; reason: string };

async function section<T>(fn: () => Promise<T>): Promise<Section<T>> {
  try {
    return { status: 'ok', data: await fn() };
  } catch (e) {
    return { status: 'unavailable', reason: e instanceof Error ? e.message : String(e) };
  }
}

export function registerBrief(app: App, s: Services): void {
  app.get('/api/v1/brief', async (ctx) => {
    const uid = await ownerId(s);
    const wsId = ctx.query.get('workspaceId') ?? undefined;

    // The workspace the owner is in: its tasks only (hand-made ones with no workspace count as personal), and only its calendars.
    const active = wsId ? await s.store.workspace(uid, wsId) : (await s.store.workspaces(uid))[0];

    const tasks = await section(async () => {
      if (!s.tasks) throw new Error('Tasks need the database.');
      return s.tasks.dueSoon(uid, undefined, wsId && active ? { workspaceId: active.id, ...(active.type !== 'company' ? { orUnassigned: true } : {}) } : {});
    });

    const approvals = await section(async () => s.gateway?.pendingApprovals(active?.id).length ?? 0);

    // Blocks added by feature plug-ins, each failing on its own like the ones above.
    const extra: Record<string, Section<unknown>> = {};
    for (const b of briefSections()) extra[b.key] = await section(() => b.load(s, uid));

    // The calendar has its own endpoint (/api/v1/calendar/day) so the screen can move between days without rebuilding the brief.
    return { generatedAt: new Date().toISOString(), tasks, approvals, ...extra };
  });
}
