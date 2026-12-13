import type { AiMode, ContentPart, ModeSetting } from '@jarvis/contracts';
import type { Queryable } from '../queryable.ts';
import type { FeatureWorkspaceType } from '../feature-workspace-types.ts';

/** Core types; installed features add their own through feature-workspace-types.ts. */
export type CoreWorkspaceType = 'personal' | 'company' | 'research' | 'custom';
export type WorkspaceType = CoreWorkspaceType | FeatureWorkspaceType;

export interface Workspace {
  id: string;
  name: string;
  type: WorkspaceType;
  mode: AiMode | null;
  localOnly: boolean;
  allowedProviderIds: string[] | null;
}

export class UserRepository {
  /**
   * First-run owner creation (user + default AI settings). No user exists yet,
   * so this goes through the narrow SECURITY DEFINER bootstrap function from
   * migration 0005 rather than a plain INSERT that forced RLS would reject.
   * Call via Database.withoutUser.
   */
  async createOwner(q: Queryable, u: { displayName: string; email?: string; timeZone?: string }): Promise<string> {
    const r = await q.query<{ id: string }>(
      'SELECT jarvis_create_owner($1, $2, $3) AS id',
      [u.displayName, u.email ?? null, u.timeZone ?? 'UTC'],
    );
    return r.rows[0]!.id;
  }

  /** The owner (first user). Readable before any session scope via migration 0005. */
  async findOwner(q: Queryable): Promise<{ id: string; displayName: string; timeZone: string } | undefined> {
    const r = await q.query<{ id: string; display_name: string; time_zone: string }>('SELECT id, display_name, time_zone FROM jarvis_owner()');
    const row = r.rows[0];
    return row ? { id: row.id, displayName: row.display_name, timeZone: row.time_zone } : undefined;
  }
}

export class WorkspaceRepository {
  async create(q: Queryable, userId: string, w: { name: string; type?: WorkspaceType; localOnly?: boolean }): Promise<string> {
    const r = await q.query<{ id: string }>(
      'INSERT INTO workspaces (user_id, name, type, local_only) VALUES ($1, $2, $3, $4) RETURNING id',
      [userId, w.name, w.type ?? 'custom', w.localOnly ?? false],
    );
    return r.rows[0]!.id;
  }

  async list(q: Queryable): Promise<Workspace[]> {
    const r = await q.query<{ id: string; name: string; type: WorkspaceType; mode: AiMode | null; local_only: boolean; allowed_provider_ids: string[] | null }>(
      'SELECT id, name, type, mode, local_only, allowed_provider_ids FROM workspaces ORDER BY created_at',
    );
    return r.rows.map((x) => ({ id: x.id, name: x.name, type: x.type, mode: x.mode, localOnly: x.local_only, allowedProviderIds: x.allowed_provider_ids }));
  }

  async get(q: Queryable, id: string): Promise<Workspace | undefined> {
    const r = await q.query<{ id: string; name: string; type: WorkspaceType; mode: AiMode | null; local_only: boolean; allowed_provider_ids: string[] | null }>(
      'SELECT id, name, type, mode, local_only, allowed_provider_ids FROM workspaces WHERE id = $1', [id],
    );
    const x = r.rows[0];
    return x ? { id: x.id, name: x.name, type: x.type, mode: x.mode, localOnly: x.local_only, allowedProviderIds: x.allowed_provider_ids } : undefined;
  }

  async setDataPolicy(q: Queryable, id: string, p: { mode?: AiMode | null; localOnly?: boolean; allowedProviderIds?: string[] | null }): Promise<void> {
    await q.query(
      `UPDATE workspaces SET mode = COALESCE($2, mode), local_only = COALESCE($3, local_only), allowed_provider_ids = COALESCE($4, allowed_provider_ids) WHERE id = $1`,
      [id, p.mode ?? null, p.localOnly ?? null, p.allowedProviderIds ?? null],
    );
  }
}

export interface AiSettingsRow {
  /** What the owner selected; 'smart' picks the concrete mode per request (ADR-0009). */
  globalMode: ModeSetting;
  localFallbackInFree: boolean;
  localEscalation: 'off' | 'ask_per_request';
  budgetLimits: Record<string, unknown>;
  /** The owner's one active model: both null = Auto inside `globalMode` (docs/architecture/active-model.md). */
  activeConnectionId: string | null;
  activeModelId: string | null;
  /** Bumped on every change of the active choice, so a second window knows to refetch. */
  activeRev: number;
}

export class AiSettingsRepository {
  async get(q: Queryable, userId: string): Promise<AiSettingsRow> {
    const r = await q.query<{ global_mode: AiMode; local_fallback_in_free: boolean; local_escalation: 'off' | 'ask_per_request'; budget_limits: Record<string, unknown>; active_connection_id: string | null; active_model_id: string | null; active_rev: number }>(
      'SELECT global_mode, local_fallback_in_free, local_escalation, budget_limits, active_connection_id, active_model_id, active_rev FROM ai_settings WHERE user_id = $1', [userId],
    );
    const x = r.rows[0];
    if (!x) return { globalMode: 'free', localFallbackInFree: false, localEscalation: 'off', budgetLimits: {}, activeConnectionId: null, activeModelId: null, activeRev: 0 };
    return { globalMode: x.global_mode, localFallbackInFree: x.local_fallback_in_free, localEscalation: x.local_escalation, budgetLimits: x.budget_limits, activeConnectionId: x.active_connection_id, activeModelId: x.active_model_id, activeRev: x.active_rev };
  }

  /** Writes the whole active choice (mode and optional pin) and bumps the revision. A null pin means Auto in the mode. */
  async setActive(q: Queryable, userId: string, a: { mode: ModeSetting; pin: { connectionId: string; modelId: string } | null }): Promise<number> {
    const r = await q.query<{ active_rev: number }>(
      'UPDATE ai_settings SET global_mode = $2, active_connection_id = $3, active_model_id = $4, active_rev = active_rev + 1 WHERE user_id = $1 RETURNING active_rev',
      [userId, a.mode, a.pin?.connectionId ?? null, a.pin?.modelId ?? null],
    );
    return r.rows[0]?.active_rev ?? 0;
  }

  async update(q: Queryable, userId: string, s: Partial<AiSettingsRow>): Promise<void> {
    await q.query(
      `UPDATE ai_settings SET global_mode = COALESCE($2, global_mode), local_fallback_in_free = COALESCE($3, local_fallback_in_free),
         local_escalation = COALESCE($4, local_escalation), budget_limits = COALESCE($5, budget_limits) WHERE user_id = $1`,
      [userId, s.globalMode ?? null, s.localFallbackInFree ?? null, s.localEscalation ?? null, s.budgetLimits ? JSON.stringify(s.budgetLimits) : null],
    );
  }
}

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';
export type Trust = 'user' | 'system' | 'untrusted';

export type MessageKind = 'model_changed' | 'summary' | 'handoff';

export interface StoredMessage {
  id: string;
  role: MessageRole;
  content: ContentPart[];
  trust: Trust;
  createdAt: string;
  /** Marker rows (a model switch, a summary of earlier messages) are role 'system' and never go into the prompt. */
  kind?: MessageKind;
  /** Assistant rows: the model that wrote it. Absent for rows from before model tracking. */
  modelId?: string;
  connectionId?: string;
  meta?: Record<string, unknown>;
}

export interface NewMessage { conversationId: string; role: MessageRole; content: ContentPart[]; trust?: Trust; requestLogId?: string; kind?: MessageKind; modelId?: string; connectionId?: string; meta?: Record<string, unknown> }

/** One part of a chat chain (a conversation row). */
export interface ChatSegment { id: string; createdAt: string; handedOffFrom: string | null; reason: string | null; localOnly: boolean }
/** A chat is a chain of segments, oldest first; the last one is the segment the id points at. */
export interface ChatChain { segments: ChatSegment[]; /** user and assistant messages across the whole chain */ messages: number }
/** Keyset position in a chain's history. `ts` keeps microseconds (JS dates cannot), so paging never skips or repeats a row. */
export interface HistoryCursor { ts: string; id: string }

interface MessageRow { id: string; role: MessageRole; content: ContentPart[]; trust: Trust; created_at: Date; kind: MessageKind | null; model_id: string | null; connection_id: string | null; meta: Record<string, unknown> | null }
const toStored = (x: MessageRow): StoredMessage => ({
  id: x.id, role: x.role, content: x.content, trust: x.trust, createdAt: x.created_at.toISOString(),
  ...(x.kind ? { kind: x.kind } : {}), ...(x.model_id ? { modelId: x.model_id } : {}), ...(x.connection_id ? { connectionId: x.connection_id } : {}), ...(x.meta ? { meta: x.meta } : {}),
});

/** What a history page says about each conversation (segment) that appears in it. */
export interface HistoryConversation { startedAt: string; origin: 'fresh' | 'handoff'; privateChat: boolean }
export type HistoryItem = StoredMessage & { conversationId: string };
export interface HistoryPage { items: HistoryItem[]; conversations: Record<string, HistoryConversation>; next?: HistoryCursor }
/** One row of the chat list: a chat is a chain of segments, identified by its newest segment. */
export interface ChatListItem { id: string; title: string; preview: string; startedAt: string; lastActivityAt: string; parts: number; messages: number; privateChat: boolean }

/** Plain one-line text for lists: markup characters stripped, whitespace collapsed, an ellipsis when cut. */
export function plainClip(t: string | null | undefined, max: number): string {
  const x = (t ?? '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, ' ').replace(/[`*_~#>|]/g, '').replace(/\s+/g, ' ').trim();
  return x.length <= max ? x : `${x.slice(0, max - 1).trimEnd()}…`;
}
const CURSOR_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

export class ConversationRepository {
  async create(q: Queryable, userId: string, c: { workspaceId: string; projectId?: string; title?: string; localOnly?: boolean }): Promise<string> {
    const r = await q.query<{ id: string }>(
      'INSERT INTO conversations (user_id, workspace_id, project_id, title, local_only) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [userId, c.workspaceId, c.projectId ?? null, c.title ?? null, c.localOnly ?? false],
    );
    return r.rows[0]!.id;
  }

  /** A Private chat stays on this computer until the owner allows cloud models for it. */
  async localOnly(q: Queryable, conversationId: string): Promise<boolean> {
    return (await q.query<{ local_only: boolean }>('SELECT local_only FROM conversations WHERE id = $1', [conversationId])).rows[0]?.local_only ?? false;
  }

  async setLocalOnly(q: Queryable, conversationId: string, on: boolean): Promise<void> {
    await q.query('UPDATE conversations SET local_only = $2 WHERE id = $1', [conversationId, on]);
  }

  async appendMessage(q: Queryable, userId: string, m: NewMessage): Promise<string> {
    const r = await q.query<{ id: string }>(
      'INSERT INTO conversation_messages (user_id, conversation_id, role, content, trust, request_log_id, kind, model_id, connection_id, meta) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id',
      [userId, m.conversationId, m.role, JSON.stringify(m.content), m.trust ?? 'user', m.requestLogId ?? null, m.kind ?? null, m.modelId ?? null, m.connectionId ?? null, m.meta ? JSON.stringify(m.meta) : null],
    );
    await q.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [m.conversationId]);
    return r.rows[0]!.id;
  }

  async messages(q: Queryable, conversationId: string): Promise<StoredMessage[]> {
    const r = await q.query<MessageRow>(
      'SELECT id, role, content, trust, created_at, kind, model_id, connection_id, meta FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [conversationId],
    );
    return r.rows.map(toStored);
  }

  /**
   * The chat the owner resumes: among the workspace's chats (chains; the head is the segment nobody was handed off from) that have
   * messages, the one with the latest activity = greatest(updated_at, opened_at). Returns the head segment.
   */
  async current(q: Queryable, workspaceId: string): Promise<string | undefined> {
    return (await q.query<{ id: string }>(
      `SELECT c.id FROM conversations c
        WHERE c.workspace_id = $1 AND NOT c.archived
          AND NOT EXISTS (SELECT 1 FROM conversations k WHERE k.handed_off_from = c.id)
          AND (c.handed_off_from IS NOT NULL OR EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id))
        ORDER BY GREATEST(c.updated_at, COALESCE(c.opened_at, c.updated_at)) DESC, c.id DESC LIMIT 1`, [workspaceId],
    )).rows[0]?.id;
  }

  /** Marks a chat as opened now (any segment id; resolves to the chain head). Returns the head id, or undefined if unknown. */
  /** The newest segment of the chat `conversationId` belongs to (itself when nothing was handed off from it); undefined when unknown. Marks nothing. */
  async head(q: Queryable, conversationId: string): Promise<string | undefined> {
    const r = await q.query<{ id: string }>(
      `WITH RECURSIVE down AS (
         SELECT id, 1 AS d FROM conversations WHERE id = $1
         UNION ALL
         SELECT c.id, down.d + 1 FROM conversations c JOIN down ON c.handed_off_from = down.id WHERE down.d < 1000
       ) SELECT id FROM down ORDER BY d DESC LIMIT 1`, [conversationId],
    );
    return r.rows[0]?.id;
  }

  async open(q: Queryable, conversationId: string): Promise<string | undefined> {
    const head = await this.head(q, conversationId);
    if (head) await q.query('UPDATE conversations SET opened_at = now() WHERE id = $1', [head]);
    return head;
  }

  /** One row per chat of the workspace (archived and empty chats left out), newest activity first, paged by keyset on (activity, head id). */
  async chats(q: Queryable, workspaceId: string, o: { limit: number; before?: HistoryCursor }): Promise<{ items: ChatListItem[]; next?: HistoryCursor }> {
    const r = await q.query<{ id: string; title: string | null; local_only: boolean; started_at: Date; activity: Date; parts: number; messages: string; first_user: string | null; last_text: string | null; cursor_ts: string }>(
      `WITH RECURSIVE walk AS (
         SELECT c.id AS head_id, c.id AS cur, c.handed_off_from, c.created_at, GREATEST(c.updated_at, COALESCE(c.opened_at, c.updated_at)) AS activity, 1 AS depth
           FROM conversations c
          WHERE c.workspace_id = $1 AND NOT c.archived AND NOT EXISTS (SELECT 1 FROM conversations k WHERE k.handed_off_from = c.id)
         UNION ALL
         SELECT w.head_id, p.id, p.handed_off_from, p.created_at, w.activity, w.depth + 1 FROM walk w JOIN conversations p ON p.id = w.handed_off_from WHERE w.depth < 1000
       ), chains AS (
         SELECT head_id AS id, max(activity) AS activity, min(created_at) AS started_at, count(*)::int AS parts, array_agg(cur) AS seg_ids FROM walk GROUP BY head_id
       ), shaped AS (
         SELECT ch.id, h.title, h.local_only, ch.started_at, ch.activity, ch.parts,
                (SELECT count(*) FROM conversation_messages m WHERE m.conversation_id = ANY(ch.seg_ids) AND m.kind IS NULL AND m.role IN ('user', 'assistant')) AS messages,
                (SELECT left(p->>'text', 600) FROM conversation_messages m, jsonb_array_elements(m.content) p
                  WHERE m.conversation_id = ANY(ch.seg_ids) AND m.kind IS NULL AND m.role = 'user' AND p->>'type' = 'text' ORDER BY m.created_at, m.id LIMIT 1) AS first_user,
                (SELECT left(p->>'text', 600) FROM conversation_messages m, jsonb_array_elements(m.content) p
                  WHERE m.conversation_id = ANY(ch.seg_ids) AND m.kind IS NULL AND m.role IN ('user', 'assistant') AND p->>'type' = 'text' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_text,
                to_char(ch.activity AT TIME ZONE 'UTC', ${CURSOR_FMT}) AS cursor_ts
           FROM chains ch JOIN conversations h ON h.id = ch.id
       )
       SELECT * FROM shaped WHERE messages > 0 AND ($2::timestamptz IS NULL OR (activity, id) < ($2::timestamptz, $3::uuid))
        ORDER BY activity DESC, id DESC LIMIT $4`, [workspaceId, o.before?.ts ?? null, o.before?.id ?? null, o.limit + 1],
    );
    const more = r.rows.length > o.limit;
    const page = r.rows.slice(0, o.limit);
    const last = page.at(-1);
    return {
      items: page.map((x) => ({
        id: x.id, title: plainClip(x.title, 80) ? plainClip(x.title, 80) : plainClip(x.first_user, 80) || 'Chat', preview: plainClip(x.last_text, 100), startedAt: x.started_at.toISOString(),
        lastActivityAt: x.activity.toISOString(), parts: x.parts, messages: Number(x.messages), privateChat: x.local_only,
      })),
      ...(more && last ? { next: { ts: last.cursor_ts, id: last.id } } : {}),
    };
  }

  /** The segments from the first one up to `conversationId` (recursive over handed_off_from), oldest first, with the message count. */
  async chain(q: Queryable, conversationId: string): Promise<ChatChain> {
    const r = await q.query<{ id: string; created_at: Date; handed_off_from: string | null; handoff_reason: string | null; local_only: boolean }>(
      `WITH RECURSIVE chain AS (
         SELECT id, handed_off_from, handoff_reason, local_only, created_at, 1 AS depth FROM conversations WHERE id = $1
         UNION ALL
         SELECT c.id, c.handed_off_from, c.handoff_reason, c.local_only, c.created_at, chain.depth + 1
           FROM conversations c JOIN chain ON c.id = chain.handed_off_from WHERE chain.depth < 1000
       ) SELECT id, created_at, handed_off_from, handoff_reason, local_only FROM chain ORDER BY depth DESC`, [conversationId],
    );
    const segments = r.rows.map((x) => ({ id: x.id, createdAt: x.created_at.toISOString(), handedOffFrom: x.handed_off_from, reason: x.handoff_reason, localOnly: x.local_only }));
    if (segments.length === 0) return { segments, messages: 0 };
    const n = await q.query<{ n: string }>(
      "SELECT count(*) AS n FROM conversation_messages WHERE conversation_id = ANY($1::uuid[]) AND kind IS NULL AND role IN ('user', 'assistant')", [segments.map((x) => x.id)],
    );
    return { segments, messages: Number(n.rows[0]!.n) };
  }

  /**
   * One page of the whole chain's messages (every segment from the first up to `conversationId`), walking backwards by keyset on
   * (created_at, id); items come oldest-first. `next` is absent when the page reaches the start of the chat.
   */
  async history(q: Queryable, conversationId: string, o: { limit: number; before?: HistoryCursor }): Promise<HistoryPage> {
    const r = await q.query<MessageRow & { conversation_id: string; cursor_ts: string }>(
      `WITH RECURSIVE chain AS (
         SELECT id, handed_off_from, 1 AS depth FROM conversations WHERE id = $1
         UNION ALL
         SELECT c.id, c.handed_off_from, chain.depth + 1 FROM conversations c JOIN chain ON c.id = chain.handed_off_from WHERE chain.depth < 1000
       )
       SELECT m.id, m.conversation_id, m.role, m.content, m.trust, m.created_at, m.kind, m.model_id, m.connection_id, m.meta,
              to_char(m.created_at AT TIME ZONE 'UTC', ${CURSOR_FMT}) AS cursor_ts
         FROM conversation_messages m
        WHERE m.conversation_id IN (SELECT id FROM chain)
          AND ($2::timestamptz IS NULL OR (m.created_at, m.id) < ($2::timestamptz, $3::uuid))
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT $4`, [conversationId, o.before?.ts ?? null, o.before?.id ?? null, o.limit + 1],
    );
    const more = r.rows.length > o.limit;
    const page = r.rows.slice(0, o.limit);
    const oldest = page.at(-1);
    const ids = [...new Set(page.map((x) => x.conversation_id))];
    const conversations: Record<string, HistoryConversation> = {};
    if (ids.length > 0) {
      const c = await q.query<{ id: string; created_at: Date; handed_off_from: string | null; local_only: boolean }>(
        'SELECT id, created_at, handed_off_from, local_only FROM conversations WHERE id = ANY($1::uuid[])', [ids],
      );
      for (const x of c.rows) conversations[x.id] = { startedAt: x.created_at.toISOString(), origin: x.handed_off_from ? 'handoff' : 'fresh', privateChat: x.local_only };
    }
    return { items: page.reverse().map((x) => ({ ...toStored(x), conversationId: x.conversation_id })), conversations, ...(more && oldest ? { next: { ts: oldest.cursor_ts, id: oldest.id } } : {}) };
  }

  /** The oldest message of the workspace's non-archived chats (the end-of-history line), or the oldest chat when none has a message. */
  async workspaceStartedAt(q: Queryable, workspaceId: string): Promise<string | null> {
    const r = await q.query<{ t: Date | null }>(
      `SELECT LEAST((SELECT min(m.created_at) FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND NOT c.archived),
                    (SELECT min(created_at) FROM conversations WHERE workspace_id = $1 AND NOT archived)) AS t`, [workspaceId],
    );
    return r.rows[0]?.t?.toISOString() ?? null;
  }

  /** Starts the next segment of a chat: same workspace and project, private flag inherited. The caller writes the marker row. */
  async createHandoffSegment(q: Queryable, fromConversationId: string, reason: string): Promise<string> {
    const r = await q.query<{ id: string }>(
      `INSERT INTO conversations (user_id, workspace_id, project_id, title, local_only, handed_off_from, handoff_reason)
       SELECT user_id, workspace_id, project_id, title, local_only, id, $2 FROM conversations WHERE id = $1 RETURNING id`, [fromConversationId, reason],
    );
    if (!r.rows[0]) throw new Error('conversation not found');
    return r.rows[0].id;
  }

  async list(q: Queryable, workspaceId: string, limit = 50): Promise<{ id: string; title: string | null; updatedAt: string }[]> {
    const r = await q.query<{ id: string; title: string | null; updated_at: Date }>(
      'SELECT id, title, updated_at FROM conversations WHERE workspace_id = $1 AND NOT archived ORDER BY updated_at DESC LIMIT $2', [workspaceId, limit],
    );
    return r.rows.map((x) => ({ id: x.id, title: x.title, updatedAt: x.updated_at.toISOString() }));
  }

  async setLockedSession(q: Queryable, id: string, session: unknown): Promise<void> {
    await q.query('UPDATE conversations SET locked_session = $2 WHERE id = $1', [id, JSON.stringify(session)]);
  }
}

export class AuditRepository {
  async record(q: Queryable, userId: string, e: { actor: string; action: string; resourceType?: string; resourceId?: string; workspaceId?: string; details?: Record<string, unknown> }): Promise<void> {
    await q.query(
      'INSERT INTO audit_logs (user_id, actor, action, resource_type, resource_id, workspace_id, details) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [userId, e.actor, e.action, e.resourceType ?? null, e.resourceId ?? null, e.workspaceId ?? null, JSON.stringify(e.details ?? {})],
    );
  }
}
