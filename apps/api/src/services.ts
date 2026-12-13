/**
 * Composition root: the services the routes need. Everything is behind an
 * interface so tests can inject fakes and the desktop shell can inject the
 * keychain-backed secret store.
 */
import type { ModelPricing, RegistryModel } from '@jarvis/ai-provider-manager';
import type { AiMode, ProviderAdapter, ProviderCatalogEntry, ProviderConnection } from '@jarvis/contracts';
import type { Router, RoutingContext, LockedSession, BudgetLimits } from '@jarvis/ai-provider-manager';
import type { Database, Workspace, StoredMessage, NewConnection, NewMessage, AiSettingsRow, ChatChain, HistoryCursor, HistoryPage, ChatListItem } from '@jarvis/database';
import type { ContentPart, ModelInfo, ConnectionAssignment } from '@jarvis/contracts';
import type { FeatureServices } from './features.list.ts';

export interface OwnerInfo { id: string; displayName: string; timeZone: string }

/** What the API needs from persistence, expressed as use-cases rather than tables. */
export interface Store {
  owner(): Promise<OwnerInfo | undefined>;
  createOwner(u: { displayName: string; timeZone?: string }): Promise<OwnerInfo>;

  workspaces(userId: string): Promise<Workspace[]>;
  workspace(userId: string, id: string): Promise<Workspace | undefined>;
  createWorkspace(userId: string, w: { name: string; type?: Workspace['type']; localOnly?: boolean }): Promise<string>;

  aiSettings(userId: string): Promise<AiSettingsRow>;
  updateAiSettings(userId: string, s: Partial<AiSettingsRow>): Promise<void>;
  /** The one active model: a mode and optionally one model inside it (null = Auto). Bumps the revision; returns it. */
  setActive(userId: string, a: { mode: AiSettingsRow['globalMode']; pin: { connectionId: string; modelId: string } | null }): Promise<number>;

  connections(userId: string): Promise<ProviderConnection[]>;
  createConnection(userId: string, c: NewConnection, secret?: { kind: 'provider_api_key'; value: string }): Promise<string>;
  updateConnection(userId: string, id: string, patch: { enabled?: boolean; priority?: number; label?: string; assignment?: ConnectionAssignment | null; preferredModelId?: string | null }): Promise<void>;
  deleteConnection(userId: string, id: string): Promise<void>;
  recordHealth(userId: string, id: string, h: { healthy: boolean; error?: string }): Promise<void>;
  replaceModels(userId: string, id: string, models: readonly ModelInfo[]): Promise<void>;
  registry(userId: string, id: string): Promise<RegistryModel[]>;
  saveRegistry(userId: string, id: string, models: readonly RegistryModel[]): Promise<void>;
  setPricing(userId: string, id: string, modelId: string, pricing: ModelPricing | null): Promise<void>;
  pricing(userId: string): Promise<Map<string, ModelPricing>>;
  /** Plaintext credential for one connection, resolved only at call time. */
  credential(userId: string, connectionId: string): Promise<string | undefined>;
  baseUrl(userId: string, connectionId: string): Promise<string | undefined>;

  conversations(userId: string, workspaceId: string): Promise<{ id: string; title: string | null; updatedAt: string }[]>;
  createConversation(userId: string, c: { workspaceId: string; title?: string; localOnly?: boolean }): Promise<string>;
  messages(userId: string, conversationId: string): Promise<StoredMessage[]>;
  appendMessage(userId: string, m: NewMessage): Promise<string>;
  /** The chat the owner resumes in a workspace: the chain with the latest activity (greatest of updated_at and opened_at); the id is its last segment. */
  currentChat(userId: string, workspaceId: string): Promise<string | undefined>;
  /** The segments of a chat, first to `conversationId`, and its message count. */
  chatChain(userId: string, conversationId: string): Promise<ChatChain>;
  /** One page of a chat's whole chain (every segment), newest first by keyset, returned oldest-first. */
  chatHistory(userId: string, conversationId: string, o: { limit: number; before?: HistoryCursor }): Promise<HistoryPage>;
  /** The owner's chats in a workspace, one row per chain, newest activity first. */
  chatList(userId: string, workspaceId: string, o: { limit: number; before?: HistoryCursor }): Promise<{ items: ChatListItem[]; next?: HistoryCursor }>;
  /** The newest segment of the chat `conversationId` belongs to, without marking it opened; undefined when unknown. */
  chatHead(userId: string, conversationId: string): Promise<string | undefined>;
  /** Marks a chat opened now (any segment id); returns the chain head, or undefined when unknown. */
  openChat(userId: string, conversationId: string): Promise<string | undefined>;
  /** The oldest message of the workspace's chats (or the oldest chat when none has a message). */
  workspaceStartedAt(userId: string, workspaceId: string): Promise<string | null>;
  /** A new segment after `fromConversationId` (workspace and private flag inherited). */
  createHandoffSegment(userId: string, fromConversationId: string, reason: string): Promise<string>;
  conversationWorkspace(userId: string, conversationId: string): Promise<string | undefined>;
  /** A Private chat stays on this computer until the owner allows cloud models for it. */
  conversationLocalOnly(userId: string, conversationId: string): Promise<boolean>;
  setConversationLocalOnly(userId: string, conversationId: string, on: boolean): Promise<void>;
  lockedSession(userId: string, conversationId: string): Promise<LockedSession | undefined>;
  setLockedSession(userId: string, conversationId: string, s: LockedSession): Promise<void>;

  /** Routing context for a user + workspace, assembled from settings, workspace policy, connections and catalog. */
  routingContext(userId: string, workspaceId: string, opts?: { privateChat?: boolean }): Promise<RoutingContext>;
  catalog(): Promise<Map<string, ProviderCatalogEntry & { adapter: string; defaultBaseUrl?: string }>>;
}

export interface AdapterFactory {
  /** Build an adapter for a connection; credential and base URL resolved by the caller. */
  create(connection: ProviderConnection, opts: { apiKey?: string; baseUrl?: string; adapter: string }): ProviderAdapter;
}

/** Recalled memory line with its source id, for context assembly + citation. */
export interface RecalledMemory { id: string; text: string; score: number }

/**
 * Chat-facing memory (spec Module 05/19). Optional: when absent (e.g. no local
 * embedder running) chat still works, just without recall. Embeddings are local
 * in every mode, so recall never changes the effective AI mode.
 */
export interface ChatMemory {
  recall(userId: string, workspaceId: string, query: string, limit?: number): Promise<RecalledMemory[]>;
  /** Fire-and-forget capture of a completed turn; must not throw into the request. */
  capture(input: { userId: string; workspaceId: string; conversationId: string; userText: string; assistantText: string; userMessageId?: string }): Promise<void>;
}

/** File ingestion + search (spec Module 16). Optional: present when a local
 * embedder and parse sidecar are available. Implemented by @jarvis/files FileService. */
export interface Files {
  ingest(input: { userId: string; workspaceId: string; filename: string; mediaType: string; bytes: Uint8Array }): Promise<{ fileId: string; chunkCount: number }>;
  search(input: { userId: string; workspaceId: string; query: string; limit?: number }): Promise<{ chunkId: string; fileId: string; filename: string; workspaceId: string; text: string; score: number }[]>;
  listFiles(userId: string, workspaceId: string): Promise<{ id: string; filename: string; mediaType: string; byteSize: number; pageCount: number | null; title: string | null; createdAt: number }[]>;
  getOriginal(userId: string, fileId: string): Promise<Uint8Array | undefined>;
  delete(userId: string, fileId: string): Promise<void>;
}

/** Core services, plus whatever the feature plug-ins add (FeatureServices comes from features.list.ts, the one file that knows them). */
export interface Services extends FeatureServices {
  store: Store;
  router: Router;
  adapters: AdapterFactory;
  db?: Database;
  budgetLimits?: (userId: string) => Promise<BudgetLimits>;
  memory?: ChatMemory;
  files?: Files;
  /** The owner's web search key (Settings). */
  webSearchKey?: import('./web-search-key.ts').WebSearchKey;
  research?: import('@jarvis/research').ResearchService;
  dev?: import('@jarvis/dev-workforce').DevTaskService;
  /** Where repositories JARVIS clones from links are kept. */
  reposDir?: string;
  /** The token saver, when it is installed and in use. */
  rtk?: { version: string } | undefined;
  devRepos?: import('./dev-repos.ts').DevRepoRegistry;
  slackScan?: import('./slack-scan.ts').SlackScanSettings;
  uiState?: import('./ui-state.ts').UiState;
  /** Phone and browser access (see remote-access.ts). */
  remote?: { access: import('./remote-access.ts').RemoteAccess; port: number; webReady: boolean; listening: () => boolean; apply: () => Promise<void> };
  slackScanner?: import('@jarvis/inbox').InboxScanner;
  notifications?: import('@jarvis/notifications').NotificationService;
  notificationSettings?: import('./notification-settings.ts').NotificationSettings;
  /** Tells the owner when their calendar changes (see calendar-watch.ts). */
  calendarWatch?: import('./calendar-watch.ts').CalendarWatchState;
  backup?: import('./backup-wiring.ts').BackupManager;
  /** Reads this owner's rows and file bytes for a full export. */
  exportSource?: () => Promise<import('@jarvis/backup').ExportSource>;
  accounts?: import('@jarvis/tool-gateway').AccountService;
  gateway?: import('@jarvis/tool-gateway').ToolGateway;
  tasks?: import('@jarvis/tasks').TaskService;
  attachments?: import('@jarvis/tasks').AttachmentService;
  signIn?: import('./signin.ts').SignInService;
  /** Runtime environment facts for capability coverage (spec 5.8.2). */
  environment?: EnvironmentInfo;
  /** The one way to call (or preview) a model (docs/architecture/active-model.md); built from the router and store when not injected. */
  ai?: import('./ai-call.ts').AiCaller;
  /** Live voice readiness from the sidecar; overrides environment.voiceReady when set. */
  voiceProbe?: () => Promise<boolean>;
}

export interface EnvironmentInfo {
  /** The backend can reach the internet right now. */
  online?: boolean;
  /** A local STT + TTS voice stack is connected. */
  voiceReady?: boolean;
  /** Facts a feature plug-in's capabilities need (for example that a runtime is installed), by key. */
  ready?: Record<string, boolean>;
}

export type { AiMode };
