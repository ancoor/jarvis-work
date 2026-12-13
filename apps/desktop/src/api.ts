import type { BriefSections } from './brief.ts';
import type { CompletedHow } from './task-completion.ts';
/**
 * Typed client for the local JARVIS API. The Tauri shell tells us the port and
 * bearer token via the `api_info` command; nothing here is persisted. Chat uses
 * the SSE endpoint, read as a fetch stream.
 */
import { invoke } from '@tauri-apps/api/core';

export interface ApiInfo {
  port: number;
  token: string;
}

export type AiMode = 'free' | 'paid' | 'local';
/** What the owner can select: a concrete mode, or Smart (ADR-0009). */
export type ModeSetting = 'smart' | AiMode;

/** Why Smart picked the tier it did. */
export interface SmartDecision {
  level: 'simple' | 'complex';
  reasons: string[];
}

export interface Health {
  ok: boolean;
  setup: boolean;
}

export interface Connection {
  id: string;
  providerId: string;
  label: string;
  connectionType: string;
  locality: string;
  billing: string;
  enabled: boolean;
  healthy: boolean;
  quotaExhausted: boolean;
  priority: number;
  assignment: { workspaceIds?: string[]; purposes?: string[] } | null;
  models: { modelId: string; capabilities: string[]; contextWindow: number }[];
  /** The model Auto uses on this connection. */
  preferredModelId?: string;
}

export interface CatalogEntry {
  providerId: string;
  displayName: string;
  adapter: string;
  defaultBaseUrl?: string;
  sameProviderAccountFallback: 'prohibited' | 'allowed';
}

export interface Workspace {
  id: string;
  name: string;
  type: string;
}

export interface AiSettings {
  globalMode: ModeSetting;
  localFallbackInFree: boolean;
  localEscalation: 'off' | 'ask_per_request';
}

/** A model the owner can pick, and the mode it belongs to (GET /ai/models). */
export interface PickerModel {
  mode: AiMode;
  connectionId: string;
  providerId: string;
  label: string;
  modelId: string;
  capabilities?: string[];
  /** A plain name ("Qwen3 4B"), never the raw id. */
  displayName?: string;
  /** How much the model can hold in mind at once, in tokens. */
  contextWindow?: number;
  healthy?: boolean;
  usable?: boolean;
  /** Whether this model may be used in the current workspace, and the rule if not. */
  allowedHere?: { ok: boolean; reason?: string };
}

/** The owner's one active model (GET /ai/active): what is chosen, how it is doing, and what answers in this workspace. */
export interface ActiveModelView {
  mode: ModeSetting;
  pin: { connectionId: string; modelId: string } | null;
  rev: number;
  state: 'ok' | 'unhealthy' | 'missing' | 'budget_paused' | 'none';
  label: string;
  modelName?: string;
  notice?: string;
  effective?: { mode: ModeSetting; modelId: string | null; label: string; here: string | null; note: string | null };
  /** Connections set aside for particular purposes: they keep beating the choice. */
  assignments: { connectionId: string; label: string; purposes: { id: string; label: string }[]; workspaceIds: string[] }[];
}

/** The provider failure behind a pause (what the provider actually reported). */
export interface PauseCause {
  classification: string;
  message: string;
  providerId: string;
  modelId: string;
}

export type ChatEvent =
  | { type: 'switched'; fromModelId?: string; toModelId: string; toLabel: string }
  | { type: 'notice'; reason: string; detail: string }
  | { type: 'routing'; connectionId: string; providerId: string; modelId: string; mode: AiMode; smart?: SmartDecision; activeRev?: number }
  | { type: 'delta'; text: string }
  | { type: 'tool'; toolId: string }
  | { type: 'done'; messageId: string; modelId: string; connectionId: string; stopReason: string; usage?: { inputTokens: number; outputTokens: number } }
  | { type: 'pause'; reason: string; options: string[]; cause?: PauseCause; notice?: { reason: string; detail: string } }
  | { type: 'error'; message: string }
  /** A handoff to a new chat part has begun (the summary is being written). */
  | { type: 'handoff_started' }
  /** The answer continues in a new part: from now on every event and send belongs to `conversationId`. */
  | { type: 'handoff'; conversationId: string; summary: string; reason: string; at?: string };

/** What the workspace's current chat is (GET /workspaces/:id/chat/current). `conversationId` is null until a first message is sent. */
export interface ChatCurrent {
  conversationId: string | null;
  startedAt: string | null;
  segmentStartedAt: string | null;
  origin: 'fresh' | 'handoff' | null;
  handoff?: { at: string; reason: string; summary: string };
  /** Parts of this chat, and the messages (yours and JARVIS's) in all of them. */
  segments: number;
  messages: number;
  privateChat: boolean;
  workspaceStartedAt?: string | null;
}
/** How full this chat's memory is (GET /conversations/:id/context). Counts are estimates. */
export interface ChatContext {
  windowTokens: number;
  usableTokens: number;
  usedTokens: number;
  ratio: number;
  handoffAt: number;
  modelId: string | null;
  modelLabel: string | null;
  estimated: boolean;
  canHandOff: boolean;
  cannotHandOffReason?: 'nothing_to_summarize';
}
/** What "Compact now" answers (POST /conversations/:id/handoff). */
export interface CompactResult { conversationId: string; summary: string; reason: 'manual' | 'context_full'; at: string }
/** One stored message of a chat's history. */
export interface ChatHistoryItem {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: { type: string; text?: string }[];
  createdAt: string;
  kind?: 'model_changed' | 'summary' | 'handoff';
  modelId?: string;
  meta?: Record<string, unknown>;
}
export interface ChatHistoryPage {
  items: ChatHistoryItem[];
  conversations?: Record<string, { startedAt: string; origin: 'fresh' | 'handoff'; privateChat: boolean }>;
  /** Cursor for the next older page; null when this page reaches the start of the chat. */
  nextBefore: string | null;
  chatStartedAt?: string | null;
}

/** One row of the Chats list: a whole chat (all its parts), identified by its newest part. */
export interface ChatListItem { id: string; title: string; preview: string; startedAt: string; lastActivityAt: string; parts: number; messages: number; privateChat: boolean }
export interface ChatListPage { items: ChatListItem[]; nextBefore: string | null }

/** True inside the desktop app. In any other browser (a phone, for example) the app talks to the computer it was loaded from. */
export const inDesktopApp = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const DEVICE_KEY = 'jarvis.device';

/** A browser that has not been paired with the computer yet. */
export class NeedsPairing extends Error {
  readonly reason: 'new' | 'revoked';
  constructor(reason: 'new' | 'revoked' = 'new') { super('This device is not paired with JARVIS yet.'); this.name = 'NeedsPairing'; this.reason = reason; }
}

const stored = (): string | null => { try { return localStorage.getItem(DEVICE_KEY); } catch { return null; } };

export interface RemoteDevice { id: string; name: string; createdAt: string; lastSeen: string | null }
export interface RemoteStatus { enabled: boolean; port: number; listening: boolean; webReady: boolean; devices: RemoteDevice[] }

export class Api {
  #base: string;
  #token: string;
  /** True when this is a paired phone or browser rather than the desktop app. */
  readonly remote: boolean;

  private constructor(info: ApiInfo & { base?: string; remote?: boolean }) {
    this.#base = info.base ?? `http://127.0.0.1:${info.port}`;
    this.#token = info.token;
    this.remote = info.remote === true;
  }

  /** Trade the code shown on the computer for this device's own sign-in. Throws a plain message when the code is wrong. */
  static async pair(code: string, name: string): Promise<void> {
    const res = await fetch(`${location.origin}/api/v1/remote/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name }) });
    const text = await res.text();
    if (!res.ok) {
      let message = 'Could not pair. Check the code and try again.';
      try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message; } catch { /* keep the plain message */ }
      throw new Error(message);
    }
    const { token } = JSON.parse(text) as { token: string };
    try { localStorage.setItem(DEVICE_KEY, token); } catch { throw new Error('This browser blocks saving, so it cannot stay signed in. Turn off private browsing and try again.'); }
  }

  /** Forget this device's sign-in (it also stops working on the computer once revoked there). */
  static unpair(): void { try { localStorage.removeItem(DEVICE_KEY); } catch { /* nothing stored */ } }

  /** The ML sidecar's /voice channel, or null when local voice isn't available (ADR-0006). */
  static async voiceUrl(): Promise<string | null> {
    if (!inDesktopApp()) return null;
    const info = await invoke<{ port: number; token: string } | null>('voice_info');
    return info ? `ws://127.0.0.1:${info.port}/voice?token=${encodeURIComponent(info.token)}` : null;
  }

  /** The ML sidecar's HTTP address and token (for the Pocket voice's install and download endpoints), or null when voice isn't available. */
  static async voiceHttp(): Promise<{ base: string; token: string } | null> {
    if (!inDesktopApp()) return null;
    const info = await invoke<{ port: number; token: string } | null>('voice_info');
    return info ? { base: `http://127.0.0.1:${info.port}`, token: info.token } : null;
  }

  /** Reads connection details from the shell, then waits for the sidecar to be healthy. */
  static async connect(opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Api> {
    if (!inDesktopApp()) return Api.#connectRemote();
    const info = await invoke<ApiInfo>('api_info');
    const api = new Api(info);
    await api.#awaitHealthy(opts.timeoutMs ?? 30_000, opts.signal);
    return api;
  }

  static async #connectRemote(): Promise<Api> {
    const token = stored();
    if (!token) throw new NeedsPairing('new');
    const api = new Api({ port: 0, token, base: location.origin, remote: true });
    try { await api.#awaitHealthy(8_000); } catch { throw new Error('Cannot reach JARVIS on your computer. Check that it is on and that Tailscale is connected on this phone.'); }
    // Health needs no sign-in, so ask for something that does: a revoked device finds out here.
    const res = await fetch(`${api.#base}/api/v1/ui/workspace`, { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
    if (res?.status === 401) { Api.unpair(); throw new NeedsPairing('revoked'); }
    return api;
  }

  remoteStatus(): Promise<RemoteStatus> { return this.#json('GET', '/api/v1/remote'); }
  setRemoteAccess(enabled: boolean): Promise<RemoteStatus> { return this.#json('PUT', '/api/v1/remote', { enabled }); }
  newPairingCode(): Promise<{ code: string; expiresAt: string }> { return this.#json('POST', '/api/v1/remote/pairing', {}); }
  revokeDevice(id: string): Promise<void> { return this.#json('DELETE', `/api/v1/remote/devices/${encodeURIComponent(id)}`); }

  async #awaitHealthy(timeoutMs = 30_000, signal?: AbortSignal): Promise<void> {
    const start = Date.now();
    for (;;) {
      if (signal?.aborted) throw new DOMException('Stopped waiting for JARVIS', 'AbortError');
      try {
        const h = await this.health();
        if (h.ok) return;
      } catch {
        /* sidecar not up yet */
      }
      if (Date.now() - start > timeoutMs) throw new Error('backend did not become ready');
      await sleep(250);
    }
  }

  /** The one request method: feature API modules (src/features/*) add their endpoints to Api through it. */
  request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return this.#json<T>(method, path, body, signal);
  }

  async #json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await fetch(this.#base + path, {
      method,
      headers: { authorization: `Bearer ${this.#token}`, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new ApiError(res.status, detail);
    }
    // An action that returns nothing (dismiss, delete, remove) answers 204 with an empty body: that is success, not something to parse.
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  toolApprovals(workspaceId: string): Promise<ToolApproval[]> {
    return this.#json('GET', `/api/v1/tools/approvals?workspaceId=${encodeURIComponent(workspaceId)}`);
  }
  resolveToolApproval(id: string, approved: boolean): Promise<{ kind: string; reason?: string; content?: string }> {
    return this.#json('POST', `/api/v1/tools/approvals/${id}/resolve`, { approved });
  }
  googleClient(): Promise<{ configured: boolean; clientId?: string }> {
    return this.#json('GET', '/api/v1/integrations/google/client');
  }
  setGoogleClient(clientId: string, clientSecret: string): Promise<unknown> {
    return this.#json('PUT', '/api/v1/integrations/google/client', { clientId, clientSecret });
  }
  githubClient(): Promise<{ configured: boolean; clientId?: string }> {
    return this.#json('GET', '/api/v1/integrations/github/client');
  }
  setGithubClient(clientId: string): Promise<unknown> {
    return this.#json('PUT', '/api/v1/integrations/github/client', { clientId });
  }
  githubRepos(accountId: string, workspaceId?: string): Promise<GithubRepoItem[]> {
    return this.#json('GET', `/api/v1/dev/github/repos?accountId=${encodeURIComponent(accountId)}${workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  }
  addGithubRepo(r: { accountId: string; fullName: string; path: string; clone: boolean; name?: string; checks?: string[]; workspaceId?: string }): Promise<DevRepoEntry> {
    return this.#json('POST', '/api/v1/dev/repos', { path: r.path, ...(r.workspaceId ? { workspaceId: r.workspaceId } : {}), ...(r.name ? { name: r.name } : {}), ...(r.checks ? { checks: r.checks } : {}), github: { accountId: r.accountId, fullName: r.fullName, clone: r.clone } });
  }
  signInIntegration(id: string): Promise<{ authUrl: string; userCode?: string }> {
    return this.#json('POST', `/api/v1/integrations/accounts/${id}/signin`, {});
  }
  executeTool(input: { toolId: string; workspaceId: string; accountId?: string; args?: Record<string, unknown> }): Promise<{ kind: string; content?: string; reason?: string; message?: string }> {
    return this.#json('POST', '/api/v1/tools/execute', { ...input, untrustedSources: [] });
  }
  integrationApps(): Promise<IntegrationApp[]> {
    return this.#json('GET', '/api/v1/integrations/apps');
  }
  integrationAccounts(): Promise<IntegrationAccount[]> {
    return this.#json('GET', '/api/v1/integrations/accounts');
  }
  addIntegrationAccount(input: { app: string; label: string; kind: 'work' | 'personal'; workspaceIds?: string[] }): Promise<{ id: string }> {
    return this.#json('POST', '/api/v1/integrations/accounts', input);
  }
  updateIntegrationAccount(id: string, patch: { label?: string; enabled?: boolean; kind?: 'work' | 'personal'; workspaceIds?: string[] | null }): Promise<unknown> {
    return this.#json('PATCH', `/api/v1/integrations/accounts/${id}`, patch);
  }
  slackClient(): Promise<{ configured: boolean; clientId?: string }> {
    return this.#json('GET', '/api/v1/integrations/slack/client');
  }
  setSlackClient(clientId: string, clientSecret: string): Promise<unknown> {
    return this.#json('PUT', '/api/v1/integrations/slack/client', { clientId, clientSecret });
  }
  /** The web search key (Settings > Models): status words only, the key itself is never returned. */
  webSearchStatus(): Promise<WebSearchStatus> {
    return this.#json('GET', '/api/v1/settings/web-search');
  }
  setWebSearchKey(key: string): Promise<WebSearchStatus> {
    return this.#json('PUT', '/api/v1/settings/web-search', { key });
  }
  removeWebSearchKey(): Promise<WebSearchStatus> {
    return this.#json('DELETE', '/api/v1/settings/web-search');
  }
  setSlackToken(id: string, token: string): Promise<unknown> {
    return this.#json('PUT', `/api/v1/integrations/accounts/${id}/token`, { token });
  }
  deleteIntegrationAccount(id: string): Promise<unknown> {
    return this.#json('DELETE', `/api/v1/integrations/accounts/${id}`);
  }
  /** One day (or any span up to four days) of the calendars the workspace may use, as structured events. */
  calendarDay(from: Date, to: Date, workspaceId?: string): Promise<unknown> {
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), ...(workspaceId ? { workspaceId } : {}) });
    return this.#json('GET', `/api/v1/calendar/day?${q}`);
  }
  brief(workspaceId?: string): Promise<Brief> {
    return this.#json('GET', `/api/v1/brief${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  }
  notifications(workspaceId: string): Promise<{ unread: number; items: import('./notifications-view.ts').Notice[]; quiet?: { enabled: boolean; start: string; end: string }; calendarChanges?: boolean }> {
    return this.#json('GET', `/api/v1/notifications?workspaceId=${encodeURIComponent(workspaceId)}`);
  }
  markNotificationsRead(ids: string[] | "all", workspaceId: string): Promise<unknown> {
    return this.#json('POST', '/api/v1/notifications/read', { ids, workspaceId });
  }
  deleteNotification(id: string): Promise<void> {
    return this.#json('DELETE', `/api/v1/notifications/${id}`);
  }
  setCalendarChanges(enabled: boolean): Promise<unknown> {
    return this.#json('PUT', '/api/v1/notifications/calendar', { enabled });
  }
  saveQuietHours(q: { enabled: boolean; start: string; end: string }): Promise<unknown> {
    return this.#json('PUT', '/api/v1/notifications/quiet', q);
  }
  devTasks(): Promise<DevTask[]> {
    return this.#json('GET', '/api/v1/dev/tasks');
  }
  /** Sign in to a git host through this computer's own git credential helper, like a terminal login. Nothing is kept by JARVIS and nothing comes back. */
  gitLogin(i: { host: string; username: string; password: string; url: string }): Promise<{ ok: true; already?: boolean }> {
    return this.#json('POST', '/api/v1/dev/git-login', i);
  }
  /** Sign in through the browser, like a terminal: this computer's credential helper opens the host's sign-in page. Waits until the owner finishes; aborting cancels. */
  gitBrowserLogin(i: { host: string; url: string }, signal?: AbortSignal): Promise<{ ok: true; already?: boolean }> {
    return this.#json('POST', '/api/v1/dev/git-login/browser', i, signal);
  }
  /** Which of a repository's branches the owner made (the newest commit on them is theirs). Slower than inspectRepo, so asked for separately; never an error. */
  repoMine(q: { path?: string; url?: string }, signal?: AbortSignal): Promise<{ mine: string[] }> {
    const p = new URLSearchParams();
    if (q.path) p.set('path', q.path);
    if (q.url) p.set('url', q.url);
    return this.#json('GET', `/api/v1/dev/repos/mine?${p.toString()}`, undefined, signal);
  }
  /** What is in a folder or behind a link: its branches and the default one. Reads only; nothing is cloned or saved. */
  inspectRepo(q: { path?: string; url?: string }, signal?: AbortSignal): Promise<RepoInspect> {
    const p = new URLSearchParams();
    if (q.path) p.set('path', q.path);
    if (q.url) p.set('url', q.url);
    return this.#json('GET', `/api/v1/dev/repos/inspect?${p.toString()}`, undefined, signal);
  }
  /** Add a repository from a folder or a link (cloned into JARVIS's own folder), with the branch work starts from. */
  /** Connect a GitHub account by signing in through the browser (this computer's Git Credential Manager). Waits until it is done; aborting cancels. */
  signInGithubBrowser(id: string, signal?: AbortSignal): Promise<{ login: string }> {
    return this.#json('POST', `/api/v1/integrations/accounts/${id}/signin-browser`, {}, signal);
  }
  addRepoFrom(input: { source: 'folder' | 'url'; path?: string; url?: string; name?: string; sourceBranch?: string; checks?: string[]; workspaceId?: string }, signal?: AbortSignal): Promise<DevRepoEntry> {
    return this.#json('POST', '/api/v1/dev/repos', input, signal);
  }
  repoBranches(id: string): Promise<{ branches: string[]; mine?: string[]; defaultBranch?: string; sourceBranch?: string; missing?: boolean }> {
    return this.#json('GET', `/api/v1/dev/repos/${id}/branches`);
  }
  setSourceBranch(id: string, branch: string): Promise<DevRepoEntry> {
    return this.#json('POST', `/api/v1/dev/repos/${id}/source-branch`, { branch });
  }
  rtkStatus(): Promise<{ enabled: boolean; version?: string }> {
    return this.#json('GET', '/api/v1/dev/rtk');
  }
  /** The repositories of one workspace (its own, plus older ones that belong to none). */
  devRepos(workspaceId?: string): Promise<DevRepoEntry[]> {
    return this.#json('GET', `/api/v1/dev/repos${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  }
  /** Keep a repository in one workspace, or (null) show it in every workspace. */
  setRepoWorkspace(id: string, workspaceId: string | null): Promise<DevRepoEntry> {
    return this.#json('POST', `/api/v1/dev/repos/${id}/workspace`, { workspaceId });
  }
  addDevRepo(r: { name: string; path: string; checks?: string[] }): Promise<DevRepoEntry> {
    return this.#json('POST', '/api/v1/dev/repos', r);
  }
  removeDevRepo(id: string): Promise<void> {
    return this.#json('DELETE', `/api/v1/dev/repos/${id}`);
  }
  messageDevTask(id: string, text: string, extra: { attachmentIds?: string[]; brief?: Partial<BriefSections> } = {}): Promise<DevTask> {
    return this.#json('POST', `/api/v1/dev/tasks/${id}/message`, { text, ...extra });
  }
  createDevTask(t: { repoId?: string; repoPath?: string; title: string; instructions?: string; brief?: Partial<BriefSections>; checks: string[]; grill?: boolean; attachmentIds?: string[] }): Promise<DevTask> {
    return this.#json('POST', '/api/v1/dev/tasks', t);
  }
  /** The exact prompt text a brief becomes, shown before anything is sent. */
  /** A model rewrites the brief into the brief headings, adding nothing. Rejects (and your text stays) when no model is available or the answer cannot be trusted. */
  restructureBrief(text: string): Promise<{ text: string }> {
    return this.#json('POST', '/api/v1/dev/brief/restructure', { text });
  }
  briefPreview(brief: Partial<BriefSections>): Promise<{ text: string }> {
    return this.#json('POST', '/api/v1/dev/brief/preview', { brief });
  }
  uploadAttachment(a: { name: string; dataBase64: string; taskId?: string }): Promise<AttachmentMeta> {
    return this.#json('POST', '/api/v1/attachments', a);
  }
  /** A task's screenshots, or with no task id the ones staged for a coding task. */
  attachments(taskId?: string): Promise<AttachmentMeta[]> {
    return this.#json('GET', `/api/v1/attachments${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ''}`);
  }
  attachment(id: string): Promise<AttachmentMeta & { dataUrl: string }> {
    return this.#json('GET', `/api/v1/attachments/${id}`);
  }
  deleteAttachment(id: string): Promise<unknown> {
    return this.#json('DELETE', `/api/v1/attachments/${id}`);
  }
  devDiff(id: string): Promise<{ text: string; truncated: boolean }> {
    return this.#json('GET', `/api/v1/dev/tasks/${id}/diff`);
  }
  cancelDevTask(id: string): Promise<unknown> {
    return this.#json('POST', `/api/v1/dev/tasks/${id}/cancel`);
  }
  discardDevTask(id: string): Promise<unknown> {
    return this.#json('POST', `/api/v1/dev/tasks/${id}/discard`);
  }
  openPullRequest(id: string): Promise<{ url: string }> {
    return this.#json('POST', `/api/v1/dev/tasks/${id}/pull-request`);
  }
  researchList(): Promise<{ canSearch: boolean; reports: { id: string; question: string; createdAt: string }[] }> {
    return this.#json('GET', '/api/v1/research');
  }
  research(question: string, urls: string[]): Promise<ResearchReport> {
    return this.#json('POST', '/api/v1/research', { question, urls });
  }
  researchReport(id: string): Promise<ResearchReport> {
    return this.#json('GET', `/api/v1/research/${id}`);
  }
  deleteResearch(id: string): Promise<void> {
    return this.#json('DELETE', `/api/v1/research/${id}`);
  }
  providerUsage(days = 30): Promise<ProviderUsage> {
    return this.#json('GET', `/api/v1/providers/usage?days=${days}`);
  }
  backupStatus(): Promise<BackupStatus> {
    return this.#json('GET', '/api/v1/backup');
  }
  saveBackupSettings(patch: { destination?: string; automatic?: boolean }): Promise<unknown> {
    return this.#json('PUT', '/api/v1/backup/settings', patch);
  }
  runBackup(): Promise<{ name: string; bytes: number; pruned: string[] }> {
    return this.#json('POST', '/api/v1/backup/run');
  }
  verifyBackup(): Promise<{ name: string; tables: number; blobs: number }> {
    return this.#json('POST', '/api/v1/backup/verify', {});
  }
  exportAllData(): Promise<{ folder: string; conversations: number; notes: number; files: number; missingFiles: string[] }> {
    return this.#json('POST', '/api/v1/backup/export');
  }
  backupRecoveryKey(): Promise<{ key: string }> {
    return this.#json('GET', '/api/v1/backup/recovery-key');
  }
  slackScanStatus(): Promise<SlackScanStatus> {
    return this.#json('GET', '/api/v1/inbox/scan');
  }
  setSlackScan(patch: { enabled?: boolean; everyMinutes?: number; sources?: { slack?: boolean; gmail?: boolean }; filters?: Partial<ScanFilters> }): Promise<SlackScanStatus> {
    return this.#json('PUT', '/api/v1/inbox/scan', patch);
  }
  resetScan(): Promise<unknown> {
    return this.#json('POST', '/api/v1/inbox/scan/reset');
  }
  updateTask(id: string, patch: { title?: string; notes?: string; priority?: string; dueAt?: string | null; category?: string | null; repoId?: string | null }): Promise<unknown> {
    return this.#json('PATCH', `/api/v1/tasks/${id}`, patch);
  }
  scanSlackNow(): Promise<SlackScanResult> {
    return this.#json('POST', '/api/v1/inbox/scan/now');
  }
  buildTask(id: string, repoId: string, brief: Partial<BriefSections>, grill: boolean): Promise<{ devTaskId: string; number: number; status: string }> {
    return this.#json('POST', `/api/v1/tasks/${id}/build`, { repoId, brief, grill });
  }
  /** The workspace that was open when the app was last used (kept on the computer, so it survives a restart). */
  activeWorkspace(): Promise<{ id: string | null }> {
    return this.#json('GET', '/api/v1/ui/workspace');
  }
  setActiveWorkspace(id: string): Promise<{ id: string }> {
    return this.#json('PUT', '/api/v1/ui/workspace', { id });
  }
  /** Tasks overdue or due soon, per workspace id. */
  dueCounts(): Promise<{ counts: Record<string, number>; summary: Record<string, { open: number; drafts: number; due: number }> }> {
    return this.#json('GET', '/api/v1/tasks/due-counts');
  }
  tasksDue(workspaceId?: string): Promise<{ overdue: TaskItem[]; soon: TaskItem[] }> {
    return this.#json('GET', `/api/v1/tasks/due${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  }
  tasks(workspaceId?: string): Promise<TaskItem[]> {
    return this.#json('GET', `/api/v1/tasks${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  }
  createTask(input: { title: string; priority?: string; dueAt?: string; recurrence?: string; workspaceId?: string }): Promise<TaskItem> {
    return this.#json('POST', '/api/v1/tasks', input);
  }
  /** Finish a task. `how` records how (done by me, already done elsewhere, built, no longer needed); a draft that is already done is accepted and finished in one step. */
  completeTask(id: string, how: { how?: CompletedHow; note?: string; link?: string } = {}): Promise<TaskItem> {
    return this.#json('POST', `/api/v1/tasks/${id}/complete`, how);
  }
  /** Say how a finished task was finished, after the fact. */
  setTaskCompletion(id: string, how: { how?: CompletedHow; note?: string; link?: string }): Promise<TaskItem> {
    return this.#json('PATCH', `/api/v1/tasks/${id}/completion`, how);
  }
  /** Undo a completion; with `draft` a draft that was marked done goes back to waiting for a decision. */
  reopenTask(id: string, opts: { draft?: boolean } = {}): Promise<unknown> {
    return this.#json('POST', `/api/v1/tasks/${id}/reopen`, opts);
  }
  /** Reject a draft: it goes, and the message it came from is remembered so it is not suggested again. */
  rejectTask(id: string): Promise<unknown> {
    return this.#json('POST', `/api/v1/tasks/${id}/reject`);
  }
  confirmTask(id: string): Promise<unknown> {
    return this.#json('POST', `/api/v1/tasks/${id}/confirm`);
  }
  deleteTask(id: string): Promise<unknown> {
    return this.#json('DELETE', `/api/v1/tasks/${id}`);
  }

  health(): Promise<Health> {
    return this.#json('GET', '/api/v1/health');
  }
  setup(displayName: string, timeZone: string): Promise<{ id: string }> {
    return this.#json('POST', '/api/v1/setup', { displayName, timeZone });
  }
  aiSettings(): Promise<AiSettings> {
    return this.#json('GET', '/api/v1/ai/settings');
  }
  setAiSettings(patch: Partial<AiSettings>): Promise<unknown> {
    return this.#json('PATCH', '/api/v1/ai/settings', patch);
  }
  catalog(): Promise<CatalogEntry[]> {
    return this.#json('GET', '/api/v1/providers/catalog');
  }
  connections(): Promise<Connection[]> {
    return this.#json('GET', '/api/v1/providers/connections');
  }
  addConnection(c: Record<string, unknown>): Promise<{ id: string }> {
    return this.#json('POST', '/api/v1/providers/connections', c);
  }
  updateConnection(id: string, patch: Record<string, unknown>): Promise<unknown> {
    return this.#json('PATCH', `/api/v1/providers/connections/${id}`, patch);
  }
  deleteConnection(id: string): Promise<unknown> {
    return this.#json('DELETE', `/api/v1/providers/connections/${id}`);
  }
  /** `probe: 'none'` only checks the connection and lists models, so it never wakes a local model. */
  validateConnection(id: string, probe?: 'none' | 'new' | 'all'): Promise<{ health: { ok: boolean; message?: string }; models: unknown[] }> {
    return this.#json('POST', `/api/v1/providers/connections/${id}/validate`, probe ? { probe } : {});
  }
  workspaces(): Promise<Workspace[]> {
    return this.#json('GET', '/api/v1/workspaces');
  }
  createWorkspace(name: string, type?: string): Promise<{ id: string }> {
    return this.#json('POST', '/api/v1/workspaces', { name, ...(type ? { type } : {}) });
  }
  createConversation(workspaceId: string): Promise<{ id: string }> {
    return this.#json('POST', '/api/v1/conversations', { workspaceId });
  }
  models(workspaceId?: string): Promise<{ defaultMode: ModeSetting; models: PickerModel[] }> {
    return this.#json('GET', `/api/v1/ai/models${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  }
  /** The owner's one active model, and with a workspace what answers there ("Using your local model here"). */
  activeModel(workspaceId?: string): Promise<ActiveModelView> {
    return this.#json('GET', `/api/v1/ai/active${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`);
  }
  /** Choose a mode (Smart, Free, Paid, Local) and optionally one model inside it. Everything follows it. */
  setActiveModel(mode: ModeSetting, pin: { connectionId: string; modelId: string } | null, workspaceId?: string): Promise<ActiveModelView> {
    return this.#json('PUT', `/api/v1/ai/active${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`, { mode, pin });
  }
  /** The chat the owner resumes in this workspace. */
  chatCurrent(workspaceId: string): Promise<ChatCurrent> {
    return this.#json('GET', `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/chat/current`);
  }
  /** A page of a chat's history (all its parts), oldest first inside the page; pass the previous page's `nextBefore` to go further back. */
  chatHistory(conversationId: string, o: { limit?: number; before?: string | null } = {}): Promise<ChatHistoryPage> {
    const q = new URLSearchParams({ limit: String(o.limit ?? 30) });
    if (o.before) q.set('before', o.before);
    return this.#json('GET', `/api/v1/conversations/${encodeURIComponent(conversationId)}/history?${q}`);
  }
  /** The workspace's chats, newest activity first, in pages. */
  chats(workspaceId: string, o: { limit?: number; before?: string | null } = {}): Promise<ChatListPage> {
    const q = new URLSearchParams({ limit: String(o.limit ?? 30) });
    if (o.before) q.set('before', o.before);
    return this.#json('GET', `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/chats?${q}`);
  }
  /** Marks a chat as the one to resume (any of its part ids). */
  openChat(conversationId: string): Promise<unknown> {
    return this.#json('POST', `/api/v1/conversations/${encodeURIComponent(conversationId)}/open`, {});
  }
  /** How much of the model's memory this chat uses. */
  chatContext(conversationId: string): Promise<ChatContext> {
    return this.#json('GET', `/api/v1/conversations/${encodeURIComponent(conversationId)}/context`);
  }
  /** Compact now: JARVIS writes a summary and carries the chat over to a new part. 409 codes: nothing_to_summarize, busy, not_current. */
  compactChat(conversationId: string): Promise<CompactResult> {
    return this.#json('POST', `/api/v1/conversations/${encodeURIComponent(conversationId)}/handoff`, {});
  }
  conversation(id: string): Promise<{ privateChat: boolean }> {
    return this.#json('GET', `/api/v1/conversations/${id}`);
  }
  /** Lets a Private chat use cloud models from now on. */
  allowCloud(id: string): Promise<{ privateChat: boolean; workspaceStaysLocal: boolean }> {
    return this.#json('POST', `/api/v1/conversations/${id}/allow-cloud`, {});
  }

  /**
   * Streams a chat turn. Yields parsed SSE events until `done`, `pause` or `error`. `autoOnce` answers this one message with Auto in the
   * current mode (a chosen model that could not answer); `retry` says the message is the same one sent again.
   */
  async *sendMessage(conversationId: string, text: string, signal?: AbortSignal, opts: { autoOnce?: boolean; retry?: boolean } = {}): AsyncGenerator<ChatEvent> {
    const res = await fetch(`${this.#base}/api/v1/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.#token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ text, ...(opts.autoOnce ? { autoOnce: true } : {}), ...(opts.retry ? { retry: true } : {}) }),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok || !res.body) throw new ApiError(res.status, await res.text().catch(() => res.statusText));

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const ev = parseSseBlock(block);
        if (ev) yield ev;
      }
    }
  }
}

export interface IntegrationApp {
  id: string;
  name: string;
  auth: string;
  blurb: string;
}
export interface IntegrationAccount {
  id: string;
  app: string;
  label: string;
  kind: 'work' | 'personal';
  enabled: boolean;
  status?: 'needs_sign_in' | 'connected' | 'error';
  workspaceIds?: string[];
  externalAccount?: string;
}

type BriefSection<T> = { status: 'ok'; data: T } | { status: 'unavailable'; reason: string };
export interface Brief {
  generatedAt: string;
  tasks: BriefSection<{ overdue: TaskItem[]; soon: TaskItem[] }>;
  approvals: BriefSection<number>;
  /** Blocks a feature adds to the brief, by its key (see features.ts). */
  [feature: string]: unknown;
}

export interface DevRepoEntry { id: string; name: string; path: string; checks: string[]; /** The workspace it belongs to; none means it shows in every workspace. */ workspaceId?: string; github?: { owner: string; repo: string; accountId?: string; defaultBranch?: string }; source?: 'folder' | 'url'; url?: string; /** The branch each task's working branch and worktree are cut from. */ sourceBranch?: string }
export interface RepoInspect { kind: 'folder' | 'url'; branches: string[]; defaultBranch?: string; name?: string; gitRoot?: string; url?: string; owner?: string; host?: string }
export interface GithubRepoItem { fullName: string; private: boolean; defaultBranch: string; cloneUrl: string; description: string; pushedAt: string; added: boolean }
export interface AttachmentMeta { id: string; name: string; mime: string; size: number; taskId?: string; createdAt: string }
export interface DevChatTurn { role: 'owner' | 'agent' | 'system'; text: string; at: string }
export interface DevSession { id: string; contextTokens: number; runs: number; compactions: number; handoffs: number; lastCompaction?: { at: string; preTokens?: number; postTokens?: number }; history: { id: string; endedBecause: string }[] }
export const shortTaskId = (id: string): string => id.replace(/-/g, '').slice(-6).toLowerCase();

export interface DevCheck { command: string; passed: boolean; exitCode: number | null; timedOut: boolean; tail: string }
export interface DevTask {
  id: string; /** The running number you say aloud: job #128. */ number: number; repoPath: string; title: string; instructions: string;
  status: 'working' | 'needs_input' | 'ready' | 'needs_work' | 'failed' | 'cancelled' | 'discarded' | 'pr_opened';
  phase: 'setup' | 'agent' | 'checks' | 'review' | 'compacting' | 'handoff' | 'done';
  branch: string; worktreePath: string; checkCommands: string[]; error?: string; createdAt: string;
  result: {
    agent?: { summary: string; turns?: number }; changedFiles?: string[]; diffStat?: string; checks?: DevCheck[];
    reviews?: { kind: 'code' | 'security'; verdict: 'approve' | 'changes'; summary: string; issues: { severity: string; text: string }[] }[];
    reasons?: string[]; pr?: { url: string }; chat?: DevChatTurn[]; question?: string; session?: DevSession; grill?: boolean; orientation?: { found: string[]; read: string[]; warning?: string }; rtk?: { commands: number; input: number; output: number; saved: number }; brief?: { sections: Partial<BriefSections>; text: string }; attachments?: { name: string; path: string; bytes: number }[];
  };
}

export interface ResearchReport {
  id: string;
  question: string;
  report: { summary: string; claims: { kind: 'verified' | 'unverified' | 'assumption' | 'estimate' | 'recommendation'; text: string; sourceIds: string[]; quote?: string }[]; gaps: string[] };
  sources: { id: string; url: string; title: string; excerpt: string }[];
  failures: { url: string; reason: string }[];
  modelId: string;
  createdAt: string;
}

export interface ProviderUsage {
  days: number;
  since: string;
  rows: { providerId: string | null; modelId: string | null; requests: number; errors: number; inputTokens: number; outputTokens: number; costUsd: number; unpriced: number; avgLatencyMs: number }[];
  perDay: { day: string; costUsd: number; requests: number }[];
  totals: { requests: number; errors: number; costUsd: number; unpriced: number };
  limits: { maxDailyUsd?: number; maxMonthlyUsd?: number; perProviderMonthlyUsd?: Record<string, number>; monthSpentUsd: number; todaySpentUsd: number };
  connections: { id: string; label: string; providerId: string; enabled: boolean; healthy: boolean; quotaExhausted: boolean }[];
}

export interface BackupStatus {
  settings: { destination?: string; automatic: boolean; lastVerifiedAt?: string; lastError?: string };
  backups: { name: string; at: string; bytes: number }[];
}
export interface TaskItem {
  id: string; title: string; notes?: string; status: 'open' | 'done'; priority: 'low' | 'normal' | 'high';
  dueAt?: string; recurrence: 'none' | 'daily' | 'weekly' | 'monthly'; source: 'user' | 'ai'; confirmed: boolean; completedAt?: string;
  sourceRef?: string; devTaskId?: string; category?: 'blocker' | 'urgent'; repoId?: string;
  /** When JARVIS fetched or created it. */
  createdAt?: string;
  /** How it was finished, with an optional note and link (for a built task, the pull request). */
  completedHow?: CompletedHow;
  completedNote?: string;
  completedLink?: string;
}

export interface ScanFilters { skipChannels: string[]; vipSenders: string[]; quietDays: number[] }
export interface SlackScanStatus { filters?: ScanFilters; enabled: boolean; sources: { slack: boolean; gmail: boolean }; everyMinutes: number; lastRun: { at: string; messages: number; drafts: number; fresh?: boolean; problems: string[]; seen?: ScanSeen[] } | null; running: boolean }
export interface ScanSeen { app: string; from: string; where: string; text: string; outcome: 'draft' | 'not a task' | 'already a task' | 'skipped'; title?: string; category?: string }
export interface SlackScanResult { accounts: number; messages: number; drafts: number; duplicates: number; fresh?: boolean; seen?: ScanSeen[]; problems: string[] }

export interface ToolApproval {
  id: string;
  workspaceId?: string;
  prompt: { action: string; account: string; targets: string[]; dataPreview: string; untrustedSources: string[] };
}

export interface WebSearchStatus { configured: boolean; source: 'setting' | 'env' | 'none'; provider: 'brave'; setAt?: string }

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function parseSseBlock(block: string): ChatEvent | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (data.length === 0) return null;
  try {
    const payload = JSON.parse(data.join('\n')) as Record<string, unknown>;
    return { type: event, ...payload } as ChatEvent;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
