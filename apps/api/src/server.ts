/**
 * JARVIS backend server. Runs headless (Part 18 seam 6): configuration
 * comes from the environment; the Tauri shell sets JARVIS_API_TOKEN and the
 * keychain-backed master key, a server run can use a passphrase instead.
 *
 *   JARVIS_DATABASE_URL=postgres://jarvis_app:...@127.0.0.1:5433/jarvis
 *   JARVIS_API_TOKEN=<random>          (required; the desktop shell generates it)
 *   JARVIS_MASTER_KEY_HEX=<64 hex>     (desktop: provided by the shell from the OS keychain)
 *   JARVIS_MASTER_PASSPHRASE=...       (headless alternative; salt in JARVIS_MASTER_SALT_HEX)
 *   JARVIS_API_PORT=4817               (default)
 *
 * Entry points: main.ts (dev, ESM) and sidecar-entry.ts (bundled desktop sidecar).
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import pg from 'pg';
import { BudgetManager, Router, resolveClaudeBinary, type BudgetLimits, type RoutingRecord } from '@jarvis/ai-provider-manager';
import { MemoryMasterKeyProvider, PassphraseMasterKeyProvider, type MasterKeyProvider } from '@jarvis/secrets';
import { Database, RequestLogRepository, scopedAccountRepo, scopedDevRepo, scopedNoticeRepo, scopedResearchRepo, scopedTaskRepo, scopedAttachmentRepo } from '@jarvis/database';
import { ResearchService, braveSearch } from '@jarvis/research';
import { DevTaskService, claudeCompactor, claudeDeveloper, findRtk, exec as devExec, plainStatus, shortId, tokensText } from '@jarvis/dev-workforce';
import { NotificationService, NudgeScheduler } from '@jarvis/notifications';
import { InboxScanner, isAttendingTitle, notATaskReason, quoteFromNotes } from '@jarvis/inbox';
import { UiState } from './ui-state.ts';
import { RemoteAccess, findWebDir } from './remote-access.ts';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { SlackScanSettings } from './slack-scan.ts';
import { NotificationSettings } from './notification-settings.ts';
import { CalendarWatchState, READ_LIMIT, watchCalendars } from './calendar-watch.ts';
import { DevRepoRegistry } from './dev-repos.ts';
import { createPullRequest, gitAuthEnv } from '@jarvis/tool-gateway';
import { AttachmentService, TaskService } from '@jarvis/tasks';
import { FileSystemBlobStore } from '@jarvis/files';
import { BackupManager } from './backup-wiring.ts';
import { AccountService, DEV_TOOLS, DevHost, SLACK_TOOLS, resolveAccount, SlackHost, TASK_AUTO_APPROVE, TASK_TOOLS, TasksHost, CALENDAR_TOOLS, CalendarHost, type CalendarEventData, GMAIL_TOOLS, GmailHost, ToolGateway, routeHosts } from '@jarvis/tool-gateway';
import { SignInService } from './signin.ts';
import { App } from './http.ts';
import { provision, provisionFromEnv } from './provision.ts';
import { registerRoutes } from './routes/index.ts';
import { PgStore } from './pg-store.ts';
import { makeAdapterFactory } from './adapters.ts';
import { createLocalModels, ensureEmbedder, jarvisDataDir } from './local-models.ts';
import { LlamaCppEmbedder } from '@jarvis/memory';
import { buildMemoryWiring } from './memory-wiring.ts';
import { createAiCaller, textFor } from './ai-call.ts';
import { buildFeatures, exportOptions, memoryCategories, purposeTable, readyFacts, strictPurposes } from './features.ts';
import { WebSearchKey } from './web-search-key.ts';
import type { Services } from './services.ts';
import { createVoiceProbe } from './voice-probe.ts';

/** Start the API server. Resolves once it is listening; exits the process on missing config. */
export async function start(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const databaseUrl = env['JARVIS_DATABASE_URL'];
  const token = env['JARVIS_API_TOKEN'];
  // Exit if the desktop app that started us is gone (a hard kill skips its tidy-up).
  const parentPid = Number(env['JARVIS_PARENT_PID']);
  if (parentPid > 0) {
    setInterval(() => {
      try { process.kill(parentPid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') process.exit(0); }
    }, 2000).unref?.();
  }
  if (!databaseUrl || !token) {
    console.error('JARVIS_DATABASE_URL and JARVIS_API_TOKEN are required');
    process.exit(1);
  }

  const master: MasterKeyProvider = env['JARVIS_MASTER_KEY_HEX']
    ? new MemoryMasterKeyProvider(Buffer.from(env['JARVIS_MASTER_KEY_HEX'], 'hex'))
    : env['JARVIS_MASTER_PASSPHRASE']
      ? new PassphraseMasterKeyProvider(env['JARVIS_MASTER_PASSPHRASE'], Buffer.from(env['JARVIS_MASTER_SALT_HEX'] ?? randomBytes(16).toString('hex'), 'hex'))
      : (() => { console.error('Provide JARVIS_MASTER_KEY_HEX (desktop) or JARVIS_MASTER_PASSPHRASE (headless)'); process.exit(1); })();

  // Installed copy, first run: migrate and give jarvis_app its login before serving (apps/api/src/provision.ts).
  const toProvision = provisionFromEnv(env);
  if (toProvision) {
    await provision(toProvision, (m) => console.log(`[provision] ${m}`));
    delete env['JARVIS_PROVISION_ADMIN_URL'];
  }

  const pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
  // A dropped database connection (Docker restart, network blip) must not crash the API:
  // the pool replaces the broken connection on the next request.
  pool.on('error', (e) => console.error(`[db] idle connection error: ${e.message}`));
  process.on('uncaughtException', (e: NodeJS.ErrnoException) => {
    if (e.code === 'ECONNRESET' || e.code === 'EPIPE') { console.error(`[db] connection reset: ${e.message}`); return; }
    console.error(e);
    process.exit(1);
  });
  const db = new Database(pool);
  const store = new PgStore(db, master);
  const requestLogs = new RequestLogRepository();

  const budgetLimits = async (userId: string): Promise<BudgetLimits> => (await store.aiSettings(userId)).budgetLimits as BudgetLimits;

  /** Adapters are built per call with credentials resolved just-in-time and never cached. */
  // Pricing is user-editable (PUT .../pricing); cache it briefly so budget checks stay cheap.
  let pricingCache: { at: number; map: Map<string, import('@jarvis/ai-provider-manager').ModelPricing> } | undefined;
  const livePricing = {
    get(modelId: string) { return pricingCache?.map.get(modelId); },
    async refresh(userId: string) { pricingCache = { at: Date.now(), map: await store.pricing(userId) }; },
  };
  const refreshPricing = async () => { const owner = await store.owner(); if (owner) await livePricing.refresh(owner.id); };
  await refreshPricing();
  setInterval(() => { void refreshPricing(); }, 60_000).unref();

  // Local models (llama.cpp): nothing is loaded now. The chat model starts on its first request
  // and the embedding model on first use; both stop when idle and when this process exits.
  const local = createLocalModels(env);
  const adapterFactory = makeAdapterFactory(local);
  const embedder = local?.hasEmbedModel
    ? new LlamaCppEmbedder({ baseUrl: local.embedUrl, model: 'nomic-embed-text', before: () => ensureEmbedder(local) })
    : undefined;
  if (local) {
    const stopAll = () => { local.chat.killNow(); local.embed.killNow(); };
    process.on('exit', stopAll);
    for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { stopAll(); process.exit(0); });
  }

  // Every purpose the core and the features call a model for; features can mark some strict (a pinned model that cannot answer pauses).
  const purposes = purposeTable();
  const router = new Router({
    strictPurposes: strictPurposes(purposes),
    adapterFor: async (connection) => {
      const owner = await store.owner();
      if (!owner) throw new Error('no owner');
      const catalog = await store.catalog();
      const entry = catalog.get(connection.providerId);
      if (!entry) throw new Error(`unknown provider ${connection.providerId}`);
      const apiKey = await store.credential(owner.id, connection.id);
      const baseUrl = (await store.baseUrl(owner.id, connection.id)) ?? entry.defaultBaseUrl;
      return adapterFactory.create(connection, { adapter: entry.adapter, ...(apiKey ? { apiKey } : {}), ...(baseUrl ? { baseUrl } : {}) });
    },
    recorder: {
      record: async (rec: RoutingRecord) => {
        await db.withUser({ userId: rec.userId }, (tx) => requestLogs.insertRouting(tx, rec));
      },
    },
    budget: new BudgetManager({
      ledger: {
        add: async (e) => { if (e.requestId) await db.withUser({ userId: e.userId }, (tx) => requestLogs.priceRequest(tx, e.requestId!, e.costUsd, e.priced ?? true)); },
        sum: (f) => db.withUser({ userId: f.userId }, (tx) => requestLogs.sumSpend(tx, f)),
      },
      pricing: livePricing,
      limits: budgetLimits,
      timeZone: env['JARVIS_TIME_ZONE'] ?? 'UTC',
    }),
  });

  // The one way to call a model: every feature below asks for a purpose and follows the owner's active model.
  const ai = createAiCaller({
    router, store, purposes,
    online: () => env['JARVIS_OFFLINE'] !== '1',
    // Background work cannot ask, so when the chosen model could not be used the owner is told once an hour, quietly, in Inbox.
    onNotice: ({ userId, purpose, notice }) => {
      const hour = new Date().toISOString().slice(0, 13);
      const title = notice.reason === 'budget_paused' ? `${purposes[purpose]?.label ?? purpose} paused: spending limit reached` : `${purposes[purpose]?.label ?? purpose} used a different model`;
      void notifications.notify(userId, { kind: 'ai_notice', title, body: notice.detail, screen: 'settings', dedupeKey: `ai:${purpose}:${notice.reason}:${hour}` }).catch(() => {});
    },
  });
  const { generateFor } = ai;

  // Optional local memory + files (spec Module 05/16). Active when the local embedding model exists.
  const { memory, files } = buildMemoryWiring({
    env: {
      ...(embedder ? { embedder } : {}),
      ...(env['JARVIS_SIDECAR_URL'] ? { sidecarUrl: env['JARVIS_SIDECAR_URL'] } : {}),
      ...(env['JARVIS_SIDECAR_TOKEN'] ? { sidecarToken: env['JARVIS_SIDECAR_TOKEN'] } : {}),
      ...(env['JARVIS_BLOB_DIR'] ? { blobDir: env['JARVIS_BLOB_DIR'] } : {}),
    },
    db,
    generateFor,
    categories: memoryCategories(),
  });

  const environment = {
    online: env['JARVIS_OFFLINE'] !== '1',
    voiceReady: env['JARVIS_VOICE_READY'] === '1',
    ready: readyFacts(env),
  };

  // Voice readiness: JARVIS_VOICE_READY=1 forces it on; otherwise ask the sidecar live.
  const voiceProbe = env['JARVIS_VOICE_READY'] !== '1' && env['JARVIS_SIDECAR_URL']
    ? createVoiceProbe({ url: env['JARVIS_SIDECAR_URL'], ...(env['JARVIS_SIDECAR_TOKEN'] ? { token: env['JARVIS_SIDECAR_TOKEN'] } : {}) })
    : undefined;

  // Research (Module 11): reports are written through the router like grading, with their own purpose so budgets and assignments can treat them separately.
  const researcher = async (prompt: string, { userId }: { userId: string }) => {
    return textFor(generateFor, 'research', { userId }, { system: 'You are a careful research analyst. You reply only with the JSON you are asked for.', messages: [{ role: 'user', content: prompt }], maxOutputTokens: 3000 });
  };
  // The web search key is the owner's saved one (encrypted), with JARVIS_BRAVE_API_KEY as the fallback.
  const webSearchKey = new WebSearchKey({ db, master, envKey: env['JARVIS_BRAVE_API_KEY'] });
  const ownerTz = async (userId: string) => { const o = await store.owner(); return (o && o.id === userId ? o.timeZone : undefined) ?? env['JARVIS_TIME_ZONE'] ?? 'UTC'; };
  const research = new ResearchService({
    repo: scopedResearchRepo(db),
    generate: researcher,
    searchFor: async (userId) => {
      const key = await webSearchKey.key(userId);
      return key ? braveSearch(key) : undefined;
    },
  });
  // Development workforce (Module 09): Claude Code is the developer; reviews are separate model runs through the router.
  const reviewer = async (kind: 'code' | 'security', prompt: string, { userId }: { userId: string }) => {
    return (await textFor(generateFor, kind === 'security' ? 'security_review' : 'code_review', { userId }, { system: kind === 'security' ? 'You are a strict application-security reviewer. You reply only with the JSON you are asked for.' : 'You are a strict, fair code reviewer. You reply only with the JSON you are asked for.', messages: [{ role: 'user', content: prompt }], maxOutputTokens: 1500 }))?.text;
  };
  const devRepoRegistry = new DevRepoRegistry(jarvisDataDir(env));
  const githubFor = async (repoPath: string): Promise<{ token: string; owner: string; repo: string; defaultBranch?: string } | undefined> => {
    const o = await store.owner();
    const entry = (await devRepoRegistry.list()).find((r) => r.path.toLowerCase() === repoPath.toLowerCase());
    if (!o || !entry?.github) return undefined;
    const accountId = entry.github.accountId ?? (await accountService.list(o.id)).find((a) => a.app === 'github' && a.enabled && a.status === 'connected')?.id;
    if (!accountId) return undefined;
    try {
      return { token: await signIn.githubToken(o.id, accountId), owner: entry.github.owner, repo: entry.github.repo, ...(entry.github.defaultBranch ? { defaultBranch: entry.github.defaultBranch } : {}) };
    } catch {
      return undefined;
    }
  };
  let notifyDev: (userId: string, t: import('@jarvis/dev-workforce').DevTask) => void = () => {};
  // The token saver (RTK) is used for every build when it is installed; JARVIS_RTK=off turns it off.
  const rtk = env['JARVIS_RTK'] === 'off' ? undefined : await findRtk();
  const dev = new DevTaskService({ onSettled: (u, t) => notifyDev(u, t), onPullRequest: async (u, t, pr) => { await taskService.completeFromBuild(u, shortId(t.id), pr.url); }, repo: scopedDevRepo(db), exec: devExec, developer: claudeDeveloper(resolveClaudeBinary(env), env['JARVIS_DEV_MODEL'] ?? 'sonnet', rtk), compactor: claudeCompactor(resolveClaudeBinary(env), env['JARVIS_DEV_MODEL'] ?? 'sonnet'), reviewer, maxRunning: Number(env['JARVIS_DEV_MAX_PARALLEL']) || 4,
    github: {
      // The connected GitHub account for a task's repository: the one the repository was added with, else the first connected one.
      pushEnv: async (t) => { const g = await githubFor(t.repoPath); return g ? gitAuthEnv(g.token) : undefined; },
      openPullRequest: async (t, pr) => {
        const g = await githubFor(t.repoPath);
        if (!g) return undefined;
        const r = await createPullRequest(g.token, { owner: g.owner, repo: g.repo, head: t.branch, base: t.baseBranch && t.baseBranch !== 'HEAD' ? t.baseBranch : g.defaultBranch ?? 'main', title: pr.title, body: pr.body });
        return { url: r.url };
      },
    }, mode: async (userId) => (await store.aiSettings(userId)).globalMode });
  // Optional features (features.list.ts): each builds its own services from the core ones above and may add nudge checks.
  const features = buildFeatures({ env, db, store, master, ai, generateFor, textFor: (purpose, who, gen) => textFor(generateFor, purpose, who, gen), webSearchKey, ownerTimeZone: ownerTz });

  // The tool gateway: no tools are registered until an integration is connected (OAuth is the
  // next step), so today it only enforces policy. Every tool call and approval goes through it.
  const accountService = new AccountService(scopedAccountRepo(db));
  const signIn = new SignInService({ db, master, accounts: accountService });
  const gmailHost = new GmailHost({ accessToken: async (accountId) => { const o = await store.owner(); if (!o) throw new Error('No owner.'); return signIn.accessToken(o.id, accountId); } });
  const calendarHost = new CalendarHost({ accessToken: async (accountId) => { const o = await store.owner(); if (!o) throw new Error('No owner.'); return signIn.accessToken(o.id, accountId); } });
  const slackHost = new SlackHost({ token: async (accountId) => { const o = await store.owner(); if (!o) throw new Error('No owner.'); return signIn.slackToken(o.id, accountId); } });
  const taskService = new TaskService(scopedTaskRepo(db));
  const attachmentService = new AttachmentService(scopedAttachmentRepo(db));
  const ownerOrThrow = async () => { const o = await store.owner(); if (!o) throw new Error('No owner.'); return o.id; };
  // Chat can see and talk to coding tasks by their short id. Replying and starting ask for approval (not auto-approved).
  const devRepos = devRepoRegistry;
  const ownerOf = async () => { const o = await store.owner(); if (!o) throw new Error('No owner.'); return o.id; };
  const describeTask = (t: import('@jarvis/dev-workforce').DevTask) => [
    `Job #${t.number} "${t.title}": ${plainStatus(t).text} [${plainStatus(t).state}; raw status ${t.status}${t.status === 'working' ? `, stage ${t.phase}` : ''}]`,
    t.result.session ? `  Claude session ${t.result.session.id} (continue it with: claude --resume ${t.result.session.id}, run in ${t.worktreePath}). Memory in use about ${tokensText(t.result.session.contextTokens)} tokens; compacted ${t.result.session.compactions} time(s); handed over to a new session ${t.result.session.handoffs} time(s).` : '',
    t.result.question ? `  Waiting for the owner: ${t.result.question}` : '',
    t.error ? `  Problem: ${t.error}` : '',
    ...(t.result.reasons ?? []).map((r) => `  Not ready because: ${r}`),
    t.result.agent?.summary ? `  Agent's last note (its own words, not proof): ${t.result.agent.summary.slice(0, 500)}` : '',
    t.status === 'ready' ? '  Ready: checks passed and both reviews approved. Open the pull request from the Develop screen.' : '',
  ].filter(Boolean).join('\n');
  const devHost = new DevHost({
    list: async () => { const all = (await dev.list(await ownerOf())).filter((t) => t.status !== 'discarded').slice(0, 20); return all.length ? all.map((t) => `Job #${t.number} ${plainStatus(t).state.replace(/_/g, ' ')}${t.status === 'working' ? ` (${t.phase})` : ''}: ${t.title}`).join('\n') : 'No coding jobs.'; },
    status: async (ref) => describeTask(await dev.find(await ownerOf(), ref)),
    reply: async (ref, text) => { const uid = await ownerOf(); const t = await dev.find(uid, ref); await dev.followUp(uid, t.id, text); return `Sent to job #${t.number}. It is working on it again; ask for its status later.`; },
    start: async (i) => {
      const uid = await ownerOf();
      const repos = await devRepos.list();
      const r = repos.find((x) => x.name.toLowerCase() === i.repo.trim().toLowerCase()) ?? repos.find((x) => x.name.toLowerCase().includes(i.repo.trim().toLowerCase()));
      if (!r) throw new Error(`No saved repository called "${i.repo}". Saved: ${repos.map((x) => x.name).join(', ') || 'none (add one on the Develop screen)'}.`);
      const t = await dev.create(uid, { repoPath: r.path, title: i.title, instructions: i.instructions, checks: r.checks, grill: true });
      return `Started job #${t.number} in ${r.name}. It works in its own copy and will ask you its questions first (before changing anything); answer them with dev.reply by id, or on the Develop screen. Ask for its status by id.`;
    },
  });
  const tasksHost = new TasksHost({
    open: async () => (await taskService.list(await ownerOrThrow(), { status: 'open' })),
    suggest: async (i) => { await taskService.create(await ownerOrThrow(), { ...i, source: 'ai' }); },
    create: async (i) => { await taskService.create(await ownerOrThrow(), { ...i, source: 'user' }); },
  });
  const gateway = new ToolGateway({
    tools: [...GMAIL_TOOLS, ...CALENDAR_TOOLS, ...SLACK_TOOLS, ...TASK_TOOLS, ...DEV_TOOLS],
    autoApprove: new Set(TASK_AUTO_APPROVE),
    accounts: async () => { const o = await store.owner(); return o ? accountService.list(o.id) : []; },
    host: routeHosts({ gmail: gmailHost, 'google-calendar': calendarHost, slack: slackHost, tasks: tasksHost, dev: devHost }, { call: async (tool) => { throw new Error(`No tool server is connected for ${tool.app}.`); } }),
    audit: (e) => console.log(`tool-audit ${JSON.stringify(e)}`),
    approvalTtlMs: 10 * 60_000,
    rate: { capacity: 30, refillPerSecond: 1 },
  });

  // Backups (spec Module 21): the dump is taken inside the Postgres container as its superuser, so no
  // admin password reaches this process. A timer backs up when the newest backup is over a day old.
  const backup = new BackupManager({
    dataDir: jarvisDataDir(env),
    master,
    user: env['JARVIS_PG_BACKUP_USER'] ?? 'postgres',
    db: new URL(databaseUrl).pathname.slice(1),
    container: env['JARVIS_PG_CONTAINER'] ?? 'jarvis-postgres-1',
    ...(env['JARVIS_BLOB_DIR'] ? { blobDir: env['JARVIS_BLOB_DIR'] } : {}),
    export: exportOptions(),
  });
  // Notifications (Module 15): stored in the app, with quiet hours; a once-a-minute check raises reminders.
  const notificationSettings = new NotificationSettings(jarvisDataDir(env));
  const notifications = new NotificationService({ repo: scopedNoticeRepo(db), quiet: () => notificationSettings.quiet(), timeZone: ownerTz });
  notifyDev = (userId, t) => {
    void (async () => {
    // The job belongs to the workspace of its repository (a repository from before workspaces were tracked belongs to none).
    const workspaceId = (await devRepoRegistry.list().catch(() => [])).find((r) => r.path === t.repoPath)?.workspaceId;
    const label = t.status === 'needs_input' ? 'needs your input' : t.status === 'ready' ? 'is ready for you to review' : t.status === 'needs_work' ? 'finished but needs work' : 'failed';
    void notifications.notify(userId, { kind: 'dev_task', title: `Job #${t.number} "${t.title}" ${label}`, ...(t.result.question ? { body: t.result.question } : t.error ? { body: t.error } : {}), screen: 'develop', ...(workspaceId ? { workspaceId } : {}), dedupeKey: `dev:${t.id}:${t.status}:${(t.result.chat ?? []).length}` }).catch(() => {});
    })();
  };
  /** A task with no workspace counts as personal, as everywhere else: the first workspace that is not a Work (company) one. */
  const taskSpace = async (u: string, t: { workspaceId?: string | undefined }): Promise<string | undefined> => t.workspaceId ?? (await store.workspaces(u)).find((w) => w.type !== 'company')?.id;
  const nudges = new NudgeScheduler({
    notifications, timeZone: ownerTz,
    sources: {
      dueTasks: async (u) => {
        const d = taskService ? await taskService.dueSoon(u) : { overdue: [], soon: [] };
        const tag = async (ts: typeof d.overdue) => Promise.all(ts.map(async (t) => { const workspaceId = await taskSpace(u, t); return { id: t.id, title: t.title, ...(workspaceId ? { workspaceId } : {}) }; }));
        return { overdue: await tag(d.overdue), soon: await tag(d.soon) };
      },
      pendingApprovals: async () => {
        const by = new Map<string, number>();
        for (const a of gateway.pendingApprovals()) by.set(a.workspaceId, (by.get(a.workspaceId) ?? 0) + 1);
        return [...by].map(([workspaceId, count]) => ({ workspaceId, count }));
      },
      backupProblem: async () => (await backup.settings()).lastError,
      extra: features.nudges,
    },
  });
  // Message scanner (Slack and Gmail): OFF until the owner turns it on. It files DRAFT tasks only; nothing is acted on.
  const slackScan = new SlackScanSettings(jarvisDataDir(env));
  const uiState = new UiState(jarvisDataDir(env));
  /** Drafts the running scan made, by the workspace they were filed in, so each workspace is told about its own. */
  const draftsBy = new Map<string, number>();
  const slackScanner = new InboxScanner({
    accounts: async (u) => {
      const on = (await slackScan.read()).sources;
      const accts = (await accountService.list(u)).filter((a) => ((a.app === 'slack' && on.slack) || (a.app === 'gmail' && on.gmail)) && a.enabled && (a.status === undefined || a.status === 'connected'));
      // Work only: a Work (company) workspace is where messages are scanned for work, never a personal one.
      const spaces = (await store.workspaces(u)).filter((w) => w.type === 'company' && !w.localOnly);
      const out: { id: string; label: string; app: string; workspaceId: string }[] = [];
      for (const a of accts) {
        // The same rule the tool gateway uses: an account is only read in a workspace it is assigned to, never a local-only one.
        const ws = spaces.find((w) => resolveAccount([a], a.app, { id: w.id, type: w.type, localOnly: w.localOnly }, a.id).kind === 'ok');
        if (ws) out.push({ id: a.id, label: a.label, app: a.app, workspaceId: ws.id });
      }
      return out;
    },
    fetchNew: async (u, account, state) => {
      const acct = (await accountService.list(u)).find((a) => a.id === account.id);
      if (!acct) throw new Error('That account is gone.');
      // The first scan of an account looks back four days; after that it continues from where the last scan stopped.
      const FOUR_DAYS = 4 * 86_400;
      return acct.app === 'gmail' ? gmailHost.recent(acct, { ...(state ? { state } : {}), firstLookSeconds: FOUR_DAYS, max: 80 }) : slackHost.recent(acct, { ...(state ? { state } : {}), firstLookSeconds: FOUR_DAYS, maxPerConversation: 40 });
    },
    draft: async (u, workspaceId, prompt) => {
      return (await textFor(generateFor, 'inbox_triage', { userId: u, workspaceId }, { system: 'You find work that people ask the owner to do. You reply only with the JSON you are asked for.', messages: [{ role: 'user', content: prompt }], maxOutputTokens: 2000 }))?.text;
    },
    createDraft: async (u, workspaceId, d) => {
      const t = await taskService.createDraft(u, {
        title: d.title, priority: d.priority, category: d.category, workspaceId, sourceRef: d.ref,
        ...(d.due ? { dueAt: `${d.due}T12:00:00.000Z` } : {}),
        notes: `From ${d.from} in ${d.conversation} (${d.ref.startsWith('gmail:') ? 'Email' : 'Slack'}${d.at ? ` at ${d.at}` : ''}):\n"${d.quote}"${d.why ? `\n\nWhy: ${d.why}` : ''}`,
      });
      if (t !== undefined) draftsBy.set(workspaceId, (draftsBy.get(workspaceId) ?? 0) + 1);
      return t !== undefined;
    },
    /** Drafts an earlier scan made that are clearly not tasks (a ping to join a meeting) are rejected, so they stop cluttering the list and are not suggested again. */
    tidy: async (u) => {
      let n = 0;
      for (const t of await taskService.list(u, { confirmed: false })) {
        if (t.source !== 'ai') continue;
        const quote = quoteFromNotes(t.notes);
        if (isAttendingTitle(t.title) || (quote && notATaskReason(quote))) { await taskService.reject(u, t.id).catch(() => undefined); n++; }
      }
      return n;
    },
    filters: async () => (await slackScan.read()).filters,
    loadState: (id) => slackScan.state(id),
    saveState: (id, st) => slackScan.saveState(id, st),
    today: async (u) => {
      const o = await store.owner();
      const tz = (o && o.id === u ? o.timeZone : undefined) ?? env['JARVIS_TIME_ZONE'] ?? 'UTC';
      const now = new Date();
      return { date: new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now), weekday: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(now), ownerName: o?.displayName ?? '' };
    },
  });
  const slackScanTick = async () => {
    try {
      const o = await store.owner();
      if (!o || !(await slackScan.due(new Date())) || slackScanner.running) return;
      draftsBy.clear();
      const r = await slackScanner.run(o.id);
      await slackScan.recordRun(r);
      for (const [workspaceId, n] of draftsBy) void notifications.notify(o.id, { kind: 'task_drafts', title: n === 1 ? '1 new task draft from your messages' : `${n} new task drafts from your messages`, body: 'Review them in Tasks. Nothing happens until you accept one.', screen: 'tasks', workspaceId, dedupeKey: `slack-drafts:${Date.now()}:${workspaceId}` }).catch(() => {});
    } catch { /* tried again next minute */ }
  };
  setInterval(() => { void slackScanTick(); }, 60_000).unref();

  // Calendar changes: a new, moved, renamed or cancelled event is announced in Notifications (and as a pop-up outside quiet hours).
  const calendarWatch = new CalendarWatchState(jarvisDataDir(env));
  const calendarTick = async () => {
    try {
      await watchCalendars({
        state: calendarWatch,
        owner: async () => { const o = await store.owner(); return o ? { id: o.id } : undefined; },
        workspaces: async (u) => (await store.workspaces(u)).map((w) => ({ id: w.id, type: w.type, localOnly: w.localOnly })),
        accounts: (u) => accountService.list(u),
        read: async (workspace, accountId, from, to) => {
          const r = await gateway.execute({ toolId: 'calendar.list_events', workspace, accountId, args: { from: from.toISOString(), to: to.toISOString(), maxResults: READ_LIMIT }, untrustedSources: [] });
          if (r.kind === 'ok') return { ok: true as const, events: (r.data as { events?: CalendarEventData[] } | undefined)?.events ?? [] };
          return { ok: false as const, error: r.kind === 'error' ? r.message : r.kind === 'denied' ? r.reason : 'Not available right now.' };
        },
        notify: (u, n) => notifications.notify(u, n),
        timeZone: ownerTz,
      });
    } catch { /* looked at again in a few minutes */ }
  };
  setInterval(() => { void calendarTick(); }, 5 * 60_000).unref();
  setTimeout(() => { void calendarTick(); }, 30_000).unref();

  const nudgeTick = async () => {
    try {
      const o = await store.owner();
      if (!o) return;
      await nudges.tick(o.id);
      await notifications.prune(o.id);
    } catch { /* a failed check is tried again next minute */ }
  };
  setInterval(() => { void nudgeTick(); }, 60_000).unref();
  setTimeout(() => { void nudgeTick(); }, 15_000).unref();
  setTimeout(() => { void backup.tick(); }, 60_000).unref();
  setInterval(() => { void backup.tick(); }, 3_600_000).unref();

  const services: Services = { ai, reposDir: join(jarvisDataDir(env), 'repos'), rtk: rtk ? { version: rtk.version } : undefined, store, router, adapters: adapterFactory, db, budgetLimits, environment, accounts: accountService, webSearchKey, backup, gateway, research, dev, slackScan, slackScanner, devRepos, notifications, notificationSettings, calendarWatch,
    exportSource: async () => {
      const o = await store.owner();
      if (!o) throw new Error('No owner.');
      const blobs = new FileSystemBlobStore(env['JARVIS_BLOB_DIR'] ?? './data/blobs');
      return {
        rows: (table) => db.withUser({ userId: o.id }, async (tx) => (await tx.query<{ r: Record<string, unknown> }>(`SELECT to_jsonb(t) AS r FROM ${table} t WHERE user_id = $1`, [o.id])).rows.map((x) => x.r)),
        blob: (hash) => blobs.get(hash),
      };
    }, signIn, tasks: taskService, attachments: attachmentService, uiState,...(voiceProbe ? { voiceProbe } : {}), ...(memory ? { memory } : {}), ...(files ? { files } : {}), ...features.services };
  // The desktop webview's origins (Tauri on Windows/macOS, and the Vite dev server).
  const allowedOrigins = env['JARVIS_ALLOWED_ORIGINS']?.split(',').map((o) => o.trim()).filter(Boolean)
    ?? ['http://tauri.localhost', 'tauri://localhost', 'http://localhost:5173'];
  // Phone access: the same app also listens on one fixed loopback port while the owner has it switched on (Tailscale publishes that port).
  const remoteAccess = new RemoteAccess(jarvisDataDir(env));
  const remotePort = Number(env['JARVIS_REMOTE_PORT'] ?? 4817);
  const webDir = findWebDir(env, jarvisDataDir(env), existsSync);
  const app = new App({ token, publicPaths: ['/api/v1/health', '/api/v1/remote/pair'], allowedOrigins, deviceAuth: (t) => remoteAccess.check(t), ...(webDir ? { webDir } : {}), log: (l) => console.log(l) });
  let remoteServer: Server | undefined;
  const applyRemote = async (): Promise<void> => {
    const want = await remoteAccess.enabled();
    if (want && !remoteServer && remotePort !== Number(env['JARVIS_API_PORT'] ?? 0)) {
      const opened = await app.listen(remotePort, '127.0.0.1');
      opened.on('close', () => { if (remoteServer === opened) remoteServer = undefined; });
      remoteServer = opened;
      console.log(`JARVIS phone access listening on http://127.0.0.1:${remotePort}`);
    } else if (!want && remoteServer) {
      remoteServer.closeAllConnections?.();
      remoteServer.close();
      remoteServer = undefined;
    }
  };
  services.remote = { access: remoteAccess, port: remotePort, webReady: !!webDir, listening: () => !!remoteServer, apply: applyRemote };
  registerRoutes(app, services);
  await applyRemote().catch((e) => console.error(`[remote] could not open phone access: ${e instanceof Error ? e.message : String(e)}`));

  const port = Number(env['JARVIS_API_PORT'] ?? 4817);
  const server = await app.listen(port, '127.0.0.1');
  console.log(`JARVIS API listening on http://127.0.0.1:${port}`);

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => { server.close(); void pool.end(); });
  }
}
