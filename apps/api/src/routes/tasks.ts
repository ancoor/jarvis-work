/** Task endpoints (Phase 5, P5-09, spec Module 08). Thin: rules live in @jarvis/tasks. */
import { DevError, shortId } from '@jarvis/dev-workforce';
import { AttachmentError, TaskError } from '@jarvis/tasks';
import { HttpError, type App } from '../http.ts';
import type { Services } from '../services.ts';
import { ownerId } from './settings.ts';

export function registerTasks(app: App, s: Services): void {
  const tasks = () => {
    if (!s.tasks) throw new HttpError(503, 'tasks_unavailable', 'Tasks need the database.');
    return s.tasks;
  };
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof TaskError) throw new HttpError(e.status, 'task_error', e.message);
      throw e;
    }
  };

  app.get('/api/v1/tasks', async (ctx) => {
    const q = ctx.query;
    const status = q.get('status') === 'open' ? 'open' as const : q.get('status') === 'done' ? 'done' as const : undefined;
    return guard(async () => tasks().list(await ownerId(s), {
      ...(status ? { status } : {}),
      ...(q.get('workspaceId') ? { workspaceId: q.get('workspaceId')!, ...((await s.store.workspace(await ownerId(s), q.get('workspaceId')!))?.type !== 'company' ? { orUnassigned: true } : {}) } : {}),
      ...(q.get('confirmed') === 'true' ? { confirmed: true } : q.get('confirmed') === 'false' ? { confirmed: false } : {}),
    }));
  });
  app.get('/api/v1/tasks/due', async (ctx) => guard(async () => {
    const uid = await ownerId(s);
    const wsId = ctx.query.get('workspaceId');
    const ws = wsId ? await s.store.workspace(uid, wsId) : undefined;
    return tasks().dueSoon(uid, undefined, ws ? { workspaceId: ws.id, ...(ws.type !== 'company' ? { orUnassigned: true } : {}) } : {});
  }));

  /** Due and overdue counts for every workspace: what is waiting where. */
  app.get('/api/v1/tasks/due-counts', async () => guard(async () => {
    const uid = await ownerId(s);
    const workspaces = await s.store.workspaces(uid);
    // `counts` is what is due; `summary` adds the approved tasks and the drafts waiting for a decision.
    return { counts: await tasks().dueCounts(uid, workspaces), summary: await tasks().summary(uid, workspaces) };
  }));

  app.post('/api/v1/tasks', async (ctx, res) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const out = await guard(async () => tasks().create(await ownerId(s), {
      title: b['title'], notes: b['notes'], priority: b['priority'], dueAt: b['dueAt'], recurrence: b['recurrence'],
      ...(typeof b['workspaceId'] === 'string' ? { workspaceId: b['workspaceId'] } : {}),
    }));
    res.status(201);
    return out;
  });
  app.patch('/api/v1/tasks/:id', async (ctx) => {
    await guard(async () => tasks().update(await ownerId(s), ctx.params['id']!, (ctx.body ?? {}) as Record<string, unknown>));
    return { ok: true };
  });
  /**
   * Send an ACCEPTED task to the coding agents. The instructions come from the owner (the screen prefills and lets them edit
   * them), never straight from a message, because the text of a task drafted from Slack was written by other people.
   */
  app.post('/api/v1/tasks/:id/build', async (ctx, res) => {
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    if (!s.dev || !s.devRepos) throw new HttpError(503, 'dev_unavailable', 'The development workforce needs the database.');
    const uid = await ownerId(s);
    const task = await guard(async () => tasks().get(uid, ctx.params['id']!));
    if (!task) throw new HttpError(404, 'not_found', 'No such task.');
    if (!task.confirmed) throw new HttpError(409, 'not_accepted', 'Accept this task before building it.');
    if (task.status !== 'open') throw new HttpError(409, 'not_open', 'This task is already done.');
    if (task.devTaskId) throw new HttpError(409, 'already_built', `This task was already sent to be built (code ${task.devTaskId}).`);
    const repo = await s.devRepos.get(typeof b['repoId'] === 'string' && b['repoId'] ? b['repoId'] : task.repoId ?? '');
    if (!repo) throw new HttpError(400, 'bad_request', 'Choose a repository first (add one on the Develop screen).');
    if (repo.workspaceId && task.workspaceId && repo.workspaceId !== task.workspaceId) throw new HttpError(400, 'bad_request', 'That repository belongs to another workspace. Choose one from this task\'s workspace.');
    const instructions = typeof b['instructions'] === 'string' ? b['instructions'] : '';
    try {
      // Screenshots attached to the task go to the agent with it; the brief (structured) is preferred over free text.
      const attachments = s.attachments ? await s.attachments.taskFiles(uid, task.id) : [];
      const dev = await s.dev.create(uid, {
        repoPath: repo.path, ...(repo.sourceBranch ? { sourceBranch: repo.sourceBranch, preferRemote: repo.source === 'url' } : {}), title: task.title, checks: repo.checks, grill: b['grill'] !== false, ...(attachments.length ? { attachments } : {}),
        ...(b['brief'] ? { brief: b['brief'] as never } : { instructions }),
      });
      await tasks().linkDev(uid, task.id, shortId(dev.id));
      res.status(202);
      return { devTaskId: shortId(dev.id), number: dev.number, status: dev.status };
    } catch (e) {
      if (e instanceof DevError) throw new HttpError(e.status, 'dev_error', e.message);
      if (e instanceof AttachmentError) throw new HttpError(e.status, 'attachment_error', e.message);
      throw e;
    }
  });
  /** Finish a task. The body may say how (done_by_me, already_done, built_by_jarvis, no_longer_needed), with a note and a link; a draft that is already done is accepted and finished in one step. */
  app.post('/api/v1/tasks/:id/complete', async (ctx) => guard(async () => tasks().complete(await ownerId(s), ctx.params['id']!, (ctx.body ?? {}) as Record<string, unknown>)));
  /** Say how a finished task was finished (the one tap completed it; this records how). */
  app.patch('/api/v1/tasks/:id/completion', async (ctx) => guard(async () => tasks().setCompletion(await ownerId(s), ctx.params['id']!, (ctx.body ?? {}) as Record<string, unknown>)));
  /** Reject a draft: it goes, and the message it came from is remembered so it is not suggested again. */
  app.post('/api/v1/tasks/:id/reject', async (ctx) => { await guard(async () => tasks().reject(await ownerId(s), ctx.params['id']!)); return { ok: true }; });
  app.post('/api/v1/tasks/:id/reopen', async (ctx) => { await guard(async () => tasks().reopen(await ownerId(s), ctx.params['id']!, { draft: ((ctx.body ?? {}) as Record<string, unknown>)['draft'] === true })); return { ok: true }; });
  app.post('/api/v1/tasks/:id/confirm', async (ctx) => { await guard(async () => tasks().confirm(await ownerId(s), ctx.params['id']!)); return { ok: true }; });
  app.delete('/api/v1/tasks/:id', async (ctx) => { await guard(async () => tasks().remove(await ownerId(s), ctx.params['id']!)); return { ok: true }; });
}
