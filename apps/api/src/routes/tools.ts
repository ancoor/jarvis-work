/**
 * Tool gateway endpoints (Phase 5, spec Modules 07/15/17): execute a tool through
 * the gateway, and answer approval requests. The approval prompt shows the action,
 * account, target, data and which untrusted source was in context. Silence is never
 * approval: a request left unanswered expires and nothing runs.
 */
import { HttpError, requireString, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerTools(app: App, s: Services): void {
  const gateway = () => {
    if (!s.gateway) throw new HttpError(503, 'tools_unavailable', 'Tools are not set up.');
    return s.gateway;
  };

  app.get('/api/v1/tools', async () => gateway().listTools().map(({ id, app: a, name, level, external }) => ({ id, app: a, name, level, external })));

  app.post('/api/v1/tools/execute', async (ctx) => {
    const uid = await ownerId(s);
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const ws = await s.store.workspace(uid, requireString(b['workspaceId'], 'workspaceId'));
    if (!ws) throw new HttpError(404, 'workspace_not_found');
    const args = b['args'] && typeof b['args'] === 'object' && !Array.isArray(b['args']) ? (b['args'] as Record<string, unknown>) : {};
    const sources = Array.isArray(b['untrustedSources']) ? (b['untrustedSources'] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    return gateway().execute({
      toolId: requireString(b['toolId'], 'toolId'),
      workspace: { id: ws.id, type: ws.type, localOnly: ws.localOnly },
      args,
      untrustedSources: sources,
      ...(typeof b['accountId'] === 'string' ? { accountId: b['accountId'] } : {}),
    });
  });

  /** With ?workspaceId=, only the approvals asked in that workspace. */
  app.get('/api/v1/tools/approvals', async (ctx) => gateway().pendingApprovals(ctx.query.get('workspaceId') ?? undefined));

  app.post('/api/v1/tools/approvals/:id/resolve', async (ctx) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    if (typeof b['approved'] !== 'boolean') throw new HttpError(400, 'bad_request', 'approved must be true or false');
    return gateway().resolveApproval(ctx.params['id']!, b['approved']);
  });
}
