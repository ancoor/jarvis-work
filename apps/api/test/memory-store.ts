/** In-memory Store for API tests. Mirrors PgStore semantics without a database. */
import { randomUUID } from 'node:crypto';
import type { ConnectionAssignment, ContentPart, ModelInfo, ProviderCatalogEntry, ProviderConnection } from '@jarvis/contracts';
import type { LockedSession, RoutingContext } from '@jarvis/ai-provider-manager';
import { plainClip } from '@jarvis/database';
import type { AiSettingsRow, ChatChain, ChatListItem, HistoryCursor, HistoryPage, NewConnection, NewMessage, StoredMessage, Workspace } from '@jarvis/database';
import type { OwnerInfo, Store } from '../src/services.ts';

import type { ModelPricing, RegistryModel } from '@jarvis/ai-provider-manager';

export class MemoryStore implements Store {
  ownerInfo: OwnerInfo | undefined;
  settings: AiSettingsRow = { globalMode: 'free', localFallbackInFree: false, localEscalation: 'off', budgetLimits: {}, activeConnectionId: null, activeModelId: null, activeRev: 0 };
  ws = new Map<string, Workspace>();
  conns = new Map<string, ProviderConnection>();
  creds = new Map<string, string>();
  baseUrls = new Map<string, string>();
  convs = new Map<string, { workspaceId: string; title: string | null; updatedAt: string; locked?: LockedSession; localOnly?: boolean; messages: StoredMessage[]; createdAt: string; openedAt?: string; handedOffFrom?: string; handoffReason?: string }>();
  #clock = 0;
  /** Strictly increasing timestamps, so order never depends on the clock's resolution. */
  tick(): string { this.#clock = Math.max(this.#clock + 1, Date.now()); return new Date(this.#clock).toISOString(); }
  catalogMap = new Map<string, ProviderCatalogEntry & { adapter: string; defaultBaseUrl?: string }>([
    ['google-gemini', { providerId: 'google-gemini', displayName: 'Gemini', adapter: 'gemini', sameProviderAccountFallback: 'prohibited' }],
    ['anthropic', { providerId: 'anthropic', displayName: 'Anthropic', adapter: 'anthropic', sameProviderAccountFallback: 'prohibited' }],
    ['llamacpp', { providerId: 'llamacpp', displayName: 'llama.cpp', adapter: 'openai_compatible', sameProviderAccountFallback: 'allowed', defaultBaseUrl: 'http://127.0.0.1:8080/v1/' }],
  ]);

  async owner() { return this.ownerInfo; }
  async createOwner(u: { displayName: string; timeZone?: string }) { this.ownerInfo = { id: randomUUID(), displayName: u.displayName, timeZone: u.timeZone ?? 'UTC' }; return this.ownerInfo; }
  async workspaces() { return [...this.ws.values()]; }
  async workspace(_u: string, id: string) { return this.ws.get(id); }
  async createWorkspace(_u: string, w: { name: string; type?: Workspace['type']; localOnly?: boolean }) {
    const id = randomUUID();
    this.ws.set(id, { id, name: w.name, type: w.type ?? 'custom', mode: null, localOnly: w.localOnly ?? false, allowedProviderIds: null });
    return id;
  }
  async aiSettings() { return this.settings; }
  async updateAiSettings(_u: string, s: Partial<AiSettingsRow>) { this.settings = { ...this.settings, ...s }; }
  async setActive(_u: string, a: { mode: AiSettingsRow['globalMode']; pin: { connectionId: string; modelId: string } | null }) {
    this.settings = { ...this.settings, globalMode: a.mode, activeConnectionId: a.pin?.connectionId ?? null, activeModelId: a.pin?.modelId ?? null, activeRev: this.settings.activeRev + 1 };
    return this.settings.activeRev;
  }
  async connections() { return [...this.conns.values()]; }
  async createConnection(_u: string, c: NewConnection, secret?: { kind: 'provider_api_key'; value: string }) {
    const id = randomUUID();
    this.conns.set(id, { id, providerId: c.providerId, label: c.label, connectionType: c.connectionType, locality: c.locality, billing: c.billing, enabled: true, healthy: true, quotaExhausted: false, priority: c.priority ?? 100, assignment: null, models: [] });
    if (secret) this.creds.set(id, secret.value);
    if (c.baseUrl) this.baseUrls.set(id, c.baseUrl);
    return id;
  }
  async updateConnection(_u: string, id: string, p: { enabled?: boolean; priority?: number; label?: string; assignment?: ConnectionAssignment | null; preferredModelId?: string | null }) {
    const c = this.conns.get(id);
    if (!c) return;
    const { preferredModelId: _old, ...rest } = c;
    const next = { ...(p.preferredModelId === null ? rest : c), ...(p.enabled !== undefined ? { enabled: p.enabled } : {}), ...(p.priority !== undefined ? { priority: p.priority } : {}), ...(p.label !== undefined ? { label: p.label } : {}), ...(p.assignment !== undefined ? { assignment: p.assignment } : {}), ...(typeof p.preferredModelId === 'string' ? { preferredModelId: p.preferredModelId } : {}) };
    this.conns.set(id, next);
  }
  async deleteConnection(_u: string, id: string) { this.conns.delete(id); this.creds.delete(id); if (this.settings.activeConnectionId === id) this.settings = { ...this.settings, activeConnectionId: null }; }
  async recordHealth(_u: string, id: string, h: { healthy: boolean }) { const c = this.conns.get(id); if (c) this.conns.set(id, { ...c, healthy: h.healthy }); }
  async replaceModels(_u: string, id: string, models: readonly ModelInfo[]) { const c = this.conns.get(id); if (c) this.conns.set(id, { ...c, models: [...models] }); }
  async credential(_u: string, id: string) { return this.creds.get(id); }
  async baseUrl(_u: string, id: string) { return this.baseUrls.get(id); }
  async conversations(_u: string, workspaceId: string) { return [...this.convs.entries()].filter(([, c]) => c.workspaceId === workspaceId).map(([id, c]) => ({ id, title: c.title, updatedAt: c.updatedAt })); }
  async createConversation(_u: string, c: { workspaceId: string; title?: string; localOnly?: boolean }) { const id = randomUUID(); this.convs.set(id, { workspaceId: c.workspaceId, title: c.title ?? null, updatedAt: new Date().toISOString(), createdAt: this.tick(), localOnly: c.localOnly ?? false, messages: [] }); return id; }
  async conversationLocalOnly(_u: string, id: string) { return this.convs.get(id)?.localOnly ?? false; }
  async setConversationLocalOnly(_u: string, id: string, on: boolean) { const c = this.convs.get(id); if (c) c.localOnly = on; }
  async messages(_u: string, id: string) { return this.convs.get(id)?.messages ?? []; }
  async appendMessage(_u: string, m: NewMessage) {
    const c = this.convs.get(m.conversationId)!;
    const id = randomUUID();
    c.updatedAt = this.tick();
    c.messages.push({ id, role: m.role, content: m.content, trust: m.trust ?? 'user', createdAt: this.tick(), ...(m.kind ? { kind: m.kind } : {}), ...(m.modelId ? { modelId: m.modelId } : {}), ...(m.connectionId ? { connectionId: m.connectionId } : {}), ...(m.meta ? { meta: m.meta } : {}) });
    return id;
  }
  #heads(workspaceId: string): string[] {
    const hasChild = new Set([...this.convs.values()].map((c) => c.handedOffFrom).filter(Boolean));
    return [...this.convs.entries()].filter(([id, c]) => c.workspaceId === workspaceId && !hasChild.has(id) && (c.handedOffFrom || c.messages.length > 0)).map(([id]) => id);
  }
  #activity(id: string): string { const c = this.convs.get(id)!; return c.openedAt && c.openedAt > c.updatedAt ? c.openedAt : c.updatedAt; }
  async currentChat(_u: string, workspaceId: string) {
    return this.#heads(workspaceId).sort((a, b) => this.#activity(b).localeCompare(this.#activity(a)))[0];
  }
  async chatHead(_u: string, id: string) {
    if (!this.convs.has(id)) return undefined;
    let head = id;
    for (let next = [...this.convs.entries()].find(([, c]) => c.handedOffFrom === head)?.[0]; next; next = [...this.convs.entries()].find(([, c]) => c.handedOffFrom === head)?.[0]) head = next;
    return head;
  }
  async openChat(u: string, id: string) {
    const head = await this.chatHead(u, id);
    if (head) this.convs.get(head)!.openedAt = this.tick();
    return head;
  }
  async chatList(u: string, workspaceId: string, o: { limit: number; before?: HistoryCursor }) {
    const rows = this.#heads(workspaceId).map((id) => ({ id, activity: this.#activity(id) })).sort((a, b) => b.activity.localeCompare(a.activity) || b.id.localeCompare(a.id));
    const older = o.before ? rows.filter((r) => r.activity < o.before!.ts || (r.activity === o.before!.ts && r.id < o.before!.id)) : rows;
    const page = older.slice(0, o.limit);
    const items: ChatListItem[] = [];
    for (const r of page) {
      const chain = await this.chatChain(u, r.id);
      const all = chain.segments.flatMap((sg) => this.convs.get(sg.id)!.messages).filter((m) => !m.kind && (m.role === 'user' || m.role === 'assistant'));
      const text = (m: StoredMessage | undefined, max: number) => plainClip((m?.content.find((p) => p.type === 'text') as { text: string } | undefined)?.text, max);
      const head = this.convs.get(r.id)!;
      items.push({ id: r.id, title: plainClip(head.title, 80) || text(all.find((m) => m.role === 'user'), 80) || 'Chat', preview: text(all.at(-1), 100), startedAt: chain.segments[0]!.createdAt, lastActivityAt: r.activity, parts: chain.segments.length, messages: all.length, privateChat: head.localOnly ?? false });
    }
    const last = page.at(-1);
    return { items, ...(older.length > page.length && last ? { next: { ts: last.activity, id: last.id } } : {}) };
  }
  #chainIds(id: string): string[] {
    const ids: string[] = [];
    for (let cur: string | undefined = id; cur && !ids.includes(cur); cur = this.convs.get(cur)?.handedOffFrom) ids.unshift(cur);
    return ids.filter((x) => this.convs.has(x));
  }
  async chatChain(_u: string, id: string): Promise<ChatChain> {
    const ids = this.#chainIds(id);
    const segments = ids.map((x) => { const c = this.convs.get(x)!; return { id: x, createdAt: c.createdAt, handedOffFrom: c.handedOffFrom ?? null, reason: c.handoffReason ?? null, localOnly: c.localOnly ?? false }; });
    return { segments, messages: ids.reduce((n, x) => n + this.convs.get(x)!.messages.filter((m) => !m.kind && (m.role === 'user' || m.role === 'assistant')).length, 0) };
  }
  async chatHistory(_u: string, id: string, o: { limit: number; before?: HistoryCursor }): Promise<HistoryPage> {
    const ids = this.#chainIds(id);
    const all = ids.flatMap((cid) => this.convs.get(cid)!.messages.map((m) => ({ ...m, conversationId: cid }))).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const older = o.before ? all.filter((m) => m.createdAt < o.before!.ts || (m.createdAt === o.before!.ts && m.id < o.before!.id)) : all;
    const items = older.slice(-o.limit);
    const conversations: HistoryPage['conversations'] = {};
    for (const m of items) { const c = this.convs.get(m.conversationId)!; conversations[m.conversationId] = { startedAt: c.createdAt, origin: c.handedOffFrom ? 'handoff' : 'fresh', privateChat: c.localOnly ?? false }; }
    return { items, conversations, ...(older.length > items.length && items[0] ? { next: { ts: items[0].createdAt, id: items[0].id } } : {}) };
  }
  async workspaceStartedAt(_u: string, workspaceId: string) {
    const mine = [...this.convs.values()].filter((c) => c.workspaceId === workspaceId);
    const times = mine.flatMap((c) => [c.createdAt, ...c.messages.map((m) => m.createdAt)]).sort();
    return times[0] ?? null;
  }
  async createHandoffSegment(_u: string, from: string, reason: string) {
    const f = this.convs.get(from)!;
    const id = randomUUID();
    this.convs.set(id, { workspaceId: f.workspaceId, title: f.title, updatedAt: new Date().toISOString(), createdAt: this.tick(), localOnly: f.localOnly ?? false, messages: [], handedOffFrom: from, handoffReason: reason });
    return id;
  }
  async conversationWorkspace(_u: string, id: string) { return this.convs.get(id)?.workspaceId; }
  async lockedSession(_u: string, id: string) { return this.convs.get(id)?.locked; }
  async setLockedSession(_u: string, id: string, s: LockedSession) { const c = this.convs.get(id); if (c) c.locked = s; }
  async routingContext(_u: string, workspaceId: string, opts: { privateChat?: boolean } = {}): Promise<RoutingContext> {
    const ws = this.ws.get(workspaceId);
    const connections = [...this.conns.values()];
    const ctx: RoutingContext = {
      layers: { global: { mode: this.settings.globalMode }, ...(ws?.localOnly ? { workspace: { localOnly: true, mode: 'local' } } : {}), ...(opts.privateChat ? { task: { mode: 'local', localOnly: true } } : {}) },
      settings: { localFallbackInFreeMode: this.settings.localFallbackInFree, localEscalation: this.settings.localEscalation },
      connections,
      catalog: this.catalogMap,
    };
    const { activeConnectionId: cid, activeModelId: mid } = this.settings;
    if (cid && mid) {
      const c = connections.find((x) => x.id === cid);
      if (c && c.models.some((m) => m.modelId === mid)) ctx.active = { mode: this.settings.globalMode, pin: { connectionId: cid, modelId: mid } };
      else ctx.activeProblem = 'missing';
    } else if (mid) ctx.activeProblem = 'missing';
    return ctx;
  }
  async catalog() { return this.catalogMap; }
  registries = new Map<string, RegistryModel[]>();
  prices = new Map<string, ModelPricing>();
  async registry(_u: string, id: string) { return this.registries.get(id) ?? []; }
  async saveRegistry(_u: string, id: string, models: readonly RegistryModel[]) {
    this.registries.set(id, [...models]);
    const c = this.conns.get(id);
    if (c) c.models = models.filter((m) => m.status !== 'missing').map((m) => ({ modelId: m.modelId, capabilities: m.status === 'active' && m.verified.length ? m.verified : m.capabilities, contextWindow: m.contextWindow }));
  }
  async setPricing(_u: string, _id: string, modelId: string, p: ModelPricing | null) { if (p) this.prices.set(modelId, p); else this.prices.delete(modelId); }
  async pricing() { return this.prices; }
}
