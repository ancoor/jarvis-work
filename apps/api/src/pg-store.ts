/**
 * Store implementation over @jarvis/database. Each call opens a user-scoped
 * transaction, so RLS applies to every statement.
 */
import type { ModelPricing, RegistryModel } from '@jarvis/ai-provider-manager';
import type { ModelInfo, ProviderCatalogEntry, ProviderConnection, ConnectionAssignment } from '@jarvis/contracts';
import type { LockedSession, RoutingContext } from '@jarvis/ai-provider-manager';
import { EnvelopeSecretStore, type MasterKeyProvider } from '@jarvis/secrets';
import {
  AiSettingsRepository, AuditRepository, ConversationRepository, Database, PgSecretRepository,
  ProviderConnectionRepository, UserRepository, WorkspaceRepository,
  type AiSettingsRow, type HistoryCursor, type NewConnection, type NewMessage, type StoredMessage, type Workspace,
} from '@jarvis/database';
import type { OwnerInfo, Store } from './services.ts';

type CatalogRow = { provider_id: string; display_name: string; adapter: string; default_base_url: string | null; same_provider_account_fallback: 'prohibited' | 'allowed'; policy_reference: string | null };

export class PgStore implements Store {
  readonly #db: Database;
  readonly #master: MasterKeyProvider;
  readonly #users = new UserRepository();
  readonly #ws = new WorkspaceRepository();
  readonly #settings = new AiSettingsRepository();
  readonly #conns = new ProviderConnectionRepository();
  readonly #convs = new ConversationRepository();
  readonly #audit = new AuditRepository();
  #catalogCache: { at: number; map: Map<string, ProviderCatalogEntry & { adapter: string; defaultBaseUrl?: string }> } | undefined;

  constructor(db: Database, master: MasterKeyProvider) {
    this.#db = db;
    this.#master = master;
  }

  async owner(): Promise<OwnerInfo | undefined> {
    return this.#db.withoutUser((q) => this.#users.findOwner(q));
  }
  async createOwner(u: { displayName: string; timeZone?: string }): Promise<OwnerInfo> {
    const id = await this.#db.withoutUser((q) => this.#users.createOwner(q, u));
    return { id, displayName: u.displayName, timeZone: u.timeZone ?? 'UTC' };
  }

  workspaces(userId: string): Promise<Workspace[]> { return this.#db.withUser({ userId }, (tx) => this.#ws.list(tx)); }
  workspace(userId: string, id: string): Promise<Workspace | undefined> { return this.#db.withUser({ userId }, (tx) => this.#ws.get(tx, id)); }
  createWorkspace(userId: string, w: { name: string; type?: Workspace['type']; localOnly?: boolean }): Promise<string> {
    return this.#db.withUser({ userId }, async (tx) => {
      const id = await this.#ws.create(tx, userId, w);
      await this.#audit.record(tx, userId, { actor: `user:${userId}`, action: 'workspace.create', resourceType: 'workspace', resourceId: id });
      return id;
    });
  }

  aiSettings(userId: string): Promise<AiSettingsRow> { return this.#db.withUser({ userId }, (tx) => this.#settings.get(tx, userId)); }
  updateAiSettings(userId: string, s: Partial<AiSettingsRow>): Promise<void> {
    return this.#db.withUser({ userId }, async (tx) => {
      await this.#settings.update(tx, userId, s);
      await this.#audit.record(tx, userId, { actor: `user:${userId}`, action: 'ai_settings.update', details: { keys: Object.keys(s) } });
    });
  }

  setActive(userId: string, a: { mode: AiSettingsRow['globalMode']; pin: { connectionId: string; modelId: string } | null }): Promise<number> {
    return this.#db.withUser({ userId }, async (tx) => {
      const rev = await this.#settings.setActive(tx, userId, a);
      await this.#audit.record(tx, userId, { actor: `user:${userId}`, action: 'ai_active.update', details: { mode: a.mode, connectionId: a.pin?.connectionId ?? null, modelId: a.pin?.modelId ?? null, rev } });
      return rev;
    });
  }

  connections(userId: string): Promise<ProviderConnection[]> { return this.#db.withUser({ userId }, (tx) => this.#conns.listForRouting(tx)); }

  createConnection(userId: string, c: NewConnection, secret?: { kind: 'provider_api_key'; value: string }): Promise<string> {
    return this.#db.withUser({ userId }, async (tx) => {
      const id = await this.#conns.create(tx, userId, c);
      if (secret) {
        const store = new EnvelopeSecretStore({ masterKey: this.#master, repository: new PgSecretRepository(tx) });
        const secretId = await store.put({ userId, kind: secret.kind, label: `${c.label} ${secret.kind}` }, secret.value);
        await tx.query('INSERT INTO provider_connection_credentials (connection_id, user_id, role, secret_id) VALUES ($1, $2, $3, $4)', [id, userId, 'api_key', secretId]);
      }
      await this.#audit.record(tx, userId, { actor: `user:${userId}`, action: 'provider_connection.create', resourceType: 'provider_connection', resourceId: id, details: { providerId: c.providerId, connectionType: c.connectionType, locality: c.locality, billing: c.billing } });
      return id;
    });
  }

  updateConnection(userId: string, id: string, patch: { enabled?: boolean; priority?: number; label?: string; assignment?: ConnectionAssignment | null; preferredModelId?: string | null }): Promise<void> {
    return this.#db.withUser({ userId }, async (tx) => {
      if (patch.enabled !== undefined) await this.#conns.setEnabled(tx, id, patch.enabled);
      if (patch.priority !== undefined) await this.#conns.setPriority(tx, id, patch.priority);
      if (patch.label !== undefined) await this.#conns.rename(tx, id, patch.label);
      if (patch.assignment !== undefined) await this.#conns.setAssignment(tx, userId, id, patch.assignment);
      if (patch.preferredModelId !== undefined) await this.#conns.setPreferredModel(tx, id, patch.preferredModelId);
      await this.#audit.record(tx, userId, { actor: `user:${userId}`, action: 'provider_connection.update', resourceType: 'provider_connection', resourceId: id, details: { keys: Object.keys(patch) } });
    });
  }

  deleteConnection(userId: string, id: string): Promise<void> {
    return this.#db.withUser({ userId }, async (tx) => {
      // Credentials cascade; delete the secret rows explicitly so nothing lingers.
      await tx.query('DELETE FROM secrets WHERE id IN (SELECT secret_id FROM provider_connection_credentials WHERE connection_id = $1)', [id]);
      await this.#conns.delete(tx, id);
      await this.#audit.record(tx, userId, { actor: `user:${userId}`, action: 'provider_connection.delete', resourceType: 'provider_connection', resourceId: id });
    });
  }

  recordHealth(userId: string, id: string, h: { healthy: boolean; error?: string }): Promise<void> { return this.#db.withUser({ userId }, (tx) => this.#conns.recordHealth(tx, id, h)); }
  replaceModels(userId: string, id: string, models: readonly ModelInfo[]): Promise<void> { return this.#db.withUser({ userId }, (tx) => this.#conns.replaceModels(tx, userId, id, models)); }
  registry(userId: string, id: string): Promise<RegistryModel[]> { return this.#db.withUser({ userId }, (tx) => this.#conns.registry(tx, id)); }
  saveRegistry(userId: string, id: string, models: readonly RegistryModel[]): Promise<void> { return this.#db.withUser({ userId }, (tx) => this.#conns.saveRegistry(tx, userId, id, models)); }
  setPricing(userId: string, id: string, modelId: string, pricing: ModelPricing | null): Promise<void> { return this.#db.withUser({ userId }, (tx) => this.#conns.setPricing(tx, id, modelId, pricing)); }
  pricing(userId: string): Promise<Map<string, ModelPricing>> { return this.#db.withUser({ userId }, (tx) => this.#conns.pricing(tx)); }

  credential(userId: string, connectionId: string): Promise<string | undefined> {
    return this.#db.withUser({ userId }, async (tx) => {
      const r = await tx.query<{ secret_id: string }>("SELECT secret_id FROM provider_connection_credentials WHERE connection_id = $1 AND role = 'api_key'", [connectionId]);
      const secretId = r.rows[0]?.secret_id;
      if (!secretId) return undefined;
      const store = new EnvelopeSecretStore({ masterKey: this.#master, repository: new PgSecretRepository(tx) });
      return store.get(secretId, { userId });
    });
  }

  baseUrl(userId: string, connectionId: string): Promise<string | undefined> {
    return this.#db.withUser({ userId }, async (tx) => {
      const r = await tx.query<{ base_url: string | null }>('SELECT base_url FROM provider_connections WHERE id = $1', [connectionId]);
      return r.rows[0]?.base_url ?? undefined;
    });
  }

  conversations(userId: string, workspaceId: string) { return this.#db.withUser({ userId }, (tx) => this.#convs.list(tx, workspaceId)); }
  createConversation(userId: string, c: { workspaceId: string; title?: string; localOnly?: boolean }): Promise<string> { return this.#db.withUser({ userId }, (tx) => this.#convs.create(tx, userId, c)); }
  messages(userId: string, conversationId: string): Promise<StoredMessage[]> { return this.#db.withUser({ userId }, (tx) => this.#convs.messages(tx, conversationId)); }
  appendMessage(userId: string, m: NewMessage): Promise<string> {
    return this.#db.withUser({ userId }, (tx) => this.#convs.appendMessage(tx, userId, m));
  }
  currentChat(userId: string, workspaceId: string) { return this.#db.withUser({ userId }, (tx) => this.#convs.current(tx, workspaceId)); }
  chatChain(userId: string, conversationId: string) { return this.#db.withUser({ userId }, (tx) => this.#convs.chain(tx, conversationId)); }
  chatHistory(userId: string, conversationId: string, o: { limit: number; before?: HistoryCursor }) { return this.#db.withUser({ userId }, (tx) => this.#convs.history(tx, conversationId, o)); }
  chatList(userId: string, workspaceId: string, o: { limit: number; before?: HistoryCursor }) { return this.#db.withUser({ userId }, (tx) => this.#convs.chats(tx, workspaceId, o)); }
  chatHead(userId: string, conversationId: string) { return this.#db.withUser({ userId }, (tx) => this.#convs.head(tx, conversationId)); }
  openChat(userId: string, conversationId: string) { return this.#db.withUser({ userId }, (tx) => this.#convs.open(tx, conversationId)); }
  workspaceStartedAt(userId: string, workspaceId: string) { return this.#db.withUser({ userId }, (tx) => this.#convs.workspaceStartedAt(tx, workspaceId)); }
  createHandoffSegment(userId: string, fromConversationId: string, reason: string) { return this.#db.withUser({ userId }, (tx) => this.#convs.createHandoffSegment(tx, fromConversationId, reason)); }
  conversationWorkspace(userId: string, conversationId: string): Promise<string | undefined> {
    return this.#db.withUser({ userId }, async (tx) => (await tx.query<{ workspace_id: string }>('SELECT workspace_id FROM conversations WHERE id = $1', [conversationId])).rows[0]?.workspace_id);
  }
  conversationLocalOnly(userId: string, conversationId: string): Promise<boolean> { return this.#db.withUser({ userId }, (tx) => this.#convs.localOnly(tx, conversationId)); }
  setConversationLocalOnly(userId: string, conversationId: string, on: boolean): Promise<void> {
    return this.#db.withUser({ userId }, async (tx) => {
      await this.#convs.setLocalOnly(tx, conversationId, on);
      await this.#audit.record(tx, userId, { actor: `user:${userId}`, action: on ? 'conversation.make_private' : 'conversation.allow_cloud', resourceType: 'conversation', resourceId: conversationId });
    });
  }
  lockedSession(userId: string, conversationId: string): Promise<LockedSession | undefined> {
    return this.#db.withUser({ userId }, async (tx) => (await tx.query<{ locked_session: LockedSession | null }>('SELECT locked_session FROM conversations WHERE id = $1', [conversationId])).rows[0]?.locked_session ?? undefined);
  }
  setLockedSession(userId: string, conversationId: string, s: LockedSession): Promise<void> { return this.#db.withUser({ userId }, (tx) => this.#convs.setLockedSession(tx, conversationId, s)); }

  async routingContext(userId: string, workspaceId: string, opts: { privateChat?: boolean } = {}): Promise<RoutingContext> {
    const [settings, ws, connections, catalog] = await Promise.all([this.aiSettings(userId), this.workspace(userId, workspaceId), this.connections(userId), this.catalog()]);
    const ctx: RoutingContext = {
      // A local-only workspace always answers locally: privacy outranks the owner's active model.
      layers: {
        global: { mode: settings.globalMode },
        ...(ws && (ws.mode || ws.localOnly) ? { workspace: { ...(ws.localOnly ? { mode: 'local' as const, localOnly: true } : { mode: ws.mode! }) } } : {}),
        ...(opts.privateChat ? { task: { mode: 'local' as const, localOnly: true } } : {}),
      },
      settings: { localFallbackInFreeMode: settings.localFallbackInFree, localEscalation: settings.localEscalation },
      connections,
      catalog,
    };
    if (ws?.allowedProviderIds) ctx.workspacePolicy = { workspaceId, allowedProviderIds: ws.allowedProviderIds };
    // The owner's pin, only while its connection still lists that model; otherwise this is Auto in the mode and the owner is told.
    if (settings.activeConnectionId && settings.activeModelId) {
      const c = connections.find((x) => x.id === settings.activeConnectionId);
      if (c && c.models.some((m) => m.modelId === settings.activeModelId)) ctx.active = { mode: settings.globalMode, pin: { connectionId: c.id, modelId: settings.activeModelId } };
      else ctx.activeProblem = 'missing';
    } else if (settings.activeModelId) ctx.activeProblem = 'missing'; // its connection was deleted
    return ctx;
  }

  async catalog() {
    if (this.#catalogCache && Date.now() - this.#catalogCache.at < 60_000) return this.#catalogCache.map;
    const rows = await this.#db.withoutUser((q) => q.query<CatalogRow>('SELECT provider_id, display_name, adapter, default_base_url, same_provider_account_fallback, policy_reference FROM provider_catalog'));
    const map = new Map<string, ProviderCatalogEntry & { adapter: string; defaultBaseUrl?: string }>();
    for (const r of rows.rows) {
      map.set(r.provider_id, { providerId: r.provider_id, displayName: r.display_name, adapter: r.adapter, sameProviderAccountFallback: r.same_provider_account_fallback, ...(r.policy_reference ? { policyReference: r.policy_reference } : {}), ...(r.default_base_url ? { defaultBaseUrl: r.default_base_url } : {}) });
    }
    this.#catalogCache = { at: Date.now(), map };
    return map;
  }
}
