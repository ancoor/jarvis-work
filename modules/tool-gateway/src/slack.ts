/**
 * Slack tools: list conversations (channels, DMs, group DMs), read recent messages, post a message. Reading is
 * `read`; posting is `high_impact`, so the gateway always asks the owner first. The owner connects with a token
 * from their own Slack app. `fetch` and the token source are injected so this is testable without Slack. Output
 * is plain text for the caller to wrap as untrusted: messages are written by other people.
 *
 * The same class also offers `recent()`, which the inbox scanner uses to fetch only what is new since last time.
 */
import type { IntegrationAccount, ToolDef } from './gateway.ts';
import type { ToolHost, ToolResult } from './execute.ts';

export const SLACK_TOOLS: ToolDef[] = [
  { id: 'slack.list_channels', app: 'slack', name: 'List Slack channels and DMs', level: 'read', external: true },
  { id: 'slack.read_channel', app: 'slack', name: 'Read a Slack channel or DM', level: 'read', external: true },
  { id: 'slack.post_message', app: 'slack', name: 'Post to Slack', level: 'high_impact', external: true, destinationArgs: ['channel'] },
];

const API = 'https://slack.com/api';
const MAX_TEXT = 1500;

interface SlackResponse { ok: boolean; error?: string; [k: string]: unknown }
interface Conversation { id: string; name?: string; user?: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean; is_member?: boolean }
interface SlackMessage { user?: string; bot_id?: string; username?: string; text?: string; ts: string; subtype?: string; thread_ts?: string }

const HINTS: Record<string, string> = {
  invalid_auth: 'The Slack token was rejected. Paste a fresh token in Connections.',
  token_revoked: 'The Slack token was revoked. Paste a fresh token in Connections.',
  not_authed: 'Paste your Slack token in Connections.',
  missing_scope: 'The Slack app is missing a permission (scope). Create it from the JARVIS manifest (Connections shows it) so it has channels, groups, im and mpim read and history scopes plus users:read, reinstall the app, and paste the new token.',
  channel_not_found: 'Slack could not find that conversation, or the app cannot see it.',
  not_in_channel: 'The Slack app is not in that channel. Invite it first.',
  ratelimited: 'Slack asked JARVIS to slow down. Try again in a minute.',
};

const when = (ts: string): string => new Date(Number(ts) * 1000).toISOString().slice(0, 16).replace('T', ' ');

export interface SlackHostOptions {
  token: (accountId: string) => Promise<string>;
  fetch?: typeof fetch;
}

/** Check a pasted token with auth.test; returns who it belongs to. Used when the owner connects. */
export async function verifySlackToken(token: string, f: typeof fetch = fetch): Promise<{ team: string; user: string }> {
  if (!/^xox[bp]-[A-Za-z0-9-]{10,}$/.test(token.trim())) throw new Error('That does not look like a Slack token (it starts with xoxb- or xoxp-).');
  const res = await f(`${API}/auth.test`, { method: 'POST', headers: { authorization: `Bearer ${token.trim()}` } });
  const body = (await res.json().catch(() => ({ ok: false, error: 'bad_response' }))) as SlackResponse;
  if (!body.ok) throw new Error(HINTS[body.error ?? ''] ?? `Slack refused the token (${body.error ?? res.status}).`);
  return { team: String(body['team'] ?? ''), user: String(body['user'] ?? '') };
}

export type ConversationKind = 'channel' | 'private' | 'dm' | 'group';

/** One message the scanner may turn into a task. */
export interface SlackItem {
  /** Stable, unique: slack:<conversation>:<ts>. Used to avoid making the same task twice. */
  ref: string;
  conversationId: string;
  conversation: string;
  kind: ConversationKind;
  fromId: string;
  from: string;
  text: string;
  ts: string;
  /** The owner was @mentioned in this message. */
  mentionsMe: boolean;
}

export interface ScanState {
  /** Newest message timestamp already seen, per conversation id. */
  since: Record<string, string>;
  /** Where to continue next time when there are more conversations than one scan covers. */
  offset: number;
}

export interface RecentResult {
  items: SlackItem[];
  state: ScanState;
  conversationsChecked: number;
  conversationsTotal: number;
  self: { id: string; name: string };
  /** Problems found on the way (for example, names could not be looked up), shown with the scan result. */
  problems?: string[];
}

export interface RecentOptions {
  state?: ScanState;
  /** On the first look at a conversation, how far back to read (seconds). Default one day. */
  firstLookSeconds?: number;
  maxConversations?: number;
  maxPerConversation?: number;
  now?: () => Date;
}

const kindOf = (c: Conversation): ConversationKind => (c.is_im ? 'dm' : c.is_mpim ? 'group' : c.is_private ? 'private' : 'channel');

export class SlackHost implements ToolHost {
  readonly #o: SlackHostOptions;
  readonly #names = new Map<string, string>();
  /** A lookup that failed is not remembered for long: a rate limit or a hiccup must not leave an id on screen until the app restarts. */
  readonly #nameFailed = new Map<string, number>();
  #nameProblem: string | undefined;

  constructor(options: SlackHostOptions) {
    this.#o = options;
  }

  async #call(account: IntegrationAccount, method: string, params: Record<string, string>, post = false): Promise<SlackResponse> {
    const token = await this.#o.token(account.id);
    const f = this.#o.fetch ?? fetch;
    const res = post
      ? await f(`${API}/${method}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(params) })
      : await f(`${API}/${method}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } });
    const body = (await res.json().catch(() => ({ ok: false, error: 'bad_response' }))) as SlackResponse;
    if (!body.ok) throw new Error(HINTS[body.error ?? ''] ?? `Slack refused the request (${body.error ?? res.status}).`);
    return body;
  }

  /** Conversations the token's owner is part of: channels, private channels, group DMs and DMs. */
  async #conversations(account: IntegrationAccount): Promise<Conversation[]> {
    const out: Conversation[] = [];
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const r = await this.#call(account, 'users.conversations', { types: 'public_channel,private_channel,mpim,im', exclude_archived: 'true', limit: '200', ...(cursor ? { cursor } : {}) });
      out.push(...((r['channels'] as Conversation[] | undefined) ?? []));
      cursor = String((r['response_metadata'] as { next_cursor?: string } | undefined)?.next_cursor ?? '');
      if (!cursor) break;
    }
    return out;
  }

  async #userName(account: IntegrationAccount, id: string): Promise<string> {
    const key = `${account.id}:${id}`;
    const hit = this.#names.get(key);
    if (hit) return hit;
    if ((this.#nameFailed.get(key) ?? 0) > Date.now()) return 'someone';
    // When Slack will not say (a missing users:read permission, a rate limit) the person is "someone": a task title must never carry a raw user id.
    try {
      const r = await this.#call(account, 'users.info', { user: id });
      const u = r['user'] as { real_name?: string; name?: string; profile?: { display_name?: string; real_name?: string } } | undefined;
      const name = u?.profile?.display_name || u?.real_name || u?.profile?.real_name || u?.name;
      if (name) { this.#names.set(key, name); return name; }
      this.#nameProblem = 'Slack gave no name for a person.';
    } catch (e) {
      this.#nameProblem = e instanceof Error ? e.message : String(e);
    }
    this.#nameFailed.set(key, Date.now() + 2 * 60_000);
    return 'someone';
  }

  async #label(account: IntegrationAccount, c: Conversation): Promise<string> {
    if (c.is_im) return `DM with ${c.user ? await this.#userName(account, c.user) : 'someone'}`;
    if (c.is_mpim) return `Group DM ${(c.name ?? '').replace(/^mpdm-/, '').replace(/-\d+$/, '').split('--').join(', ')}`.trim();
    return `#${c.name ?? c.id}${c.is_private ? ' (private)' : ''}`;
  }

  /** A name like #general, "dm:Sam", "DM with Sam" or a raw id, to a conversation id. */
  async #resolve(account: IntegrationAccount, wanted: string): Promise<string | undefined> {
    if (/^[CGD][A-Z0-9]{6,}$/.test(wanted)) return wanted;
    const all = await this.#conversations(account);
    const lower = wanted.toLowerCase().replace(/^#/, '');
    const direct = all.find((c) => !c.is_im && c.name?.toLowerCase() === lower);
    if (direct) return direct.id;
    const person = lower.replace(/^(dm( with)?|group dm)[: ]\s*/, '').trim();
    for (const c of all.filter((x) => x.is_im).slice(0, 80)) {
      if ((await this.#label(account, c)).toLowerCase().replace(/^dm with /, '') === person) return c.id;
    }
    return undefined;
  }

  async call(tool: ToolDef, account: IntegrationAccount | undefined, args: Record<string, unknown>): Promise<ToolResult> {
    if (!account) return { content: 'Choose a Slack account first.', isError: true };
    try {
      if (tool.id === 'slack.list_channels') {
        const all = await this.#conversations(account);
        if (all.length === 0) return { content: 'No conversations visible to the app.' };
        const lines: string[] = [];
        for (const c of all.slice(0, 100)) lines.push(await this.#label(account, c));
        return { content: lines.join('\n') };
      }
      const wanted = typeof args['channel'] === 'string' ? args['channel'].trim() : '';
      if (!wanted) return { content: 'channel is required (a name like #general, or DM with a person).', isError: true };
      const id = await this.#resolve(account, wanted);
      if (!id) return { content: `No channel or DM named ${wanted}.`, isError: true };

      if (tool.id === 'slack.read_channel') {
        const limit = Math.min(Math.max(Number(args['limit'] ?? 15) || 15, 1), 30);
        const r = await this.#call(account, 'conversations.history', { channel: id, limit: String(limit) });
        const msgs = ((r['messages'] as SlackMessage[] | undefined) ?? []).slice().reverse();
        if (msgs.length === 0) return { content: 'No recent messages.' };
        const lines: string[] = [];
        for (const m of msgs) lines.push(`[${when(m.ts)}] ${m.user ? await this.#userName(account, m.user) : (m.username ?? m.bot_id ?? 'someone')}: ${(m.text ?? '').replace(/\s+/g, ' ').slice(0, MAX_TEXT)}`);
        return { content: lines.join('\n') };
      }
      if (tool.id === 'slack.post_message') {
        const text = typeof args['text'] === 'string' ? args['text'] : '';
        if (!text.trim()) return { content: 'text is required.', isError: true };
        await this.#call(account, 'chat.postMessage', { channel: id, text }, true);
        return { content: `Posted to ${wanted}.` };
      }
      return { content: `Unknown Slack tool ${tool.id}.`, isError: true };
    } catch (e) {
      return { content: e instanceof Error ? e.message : String(e), isError: true };
    }
  }

  /**
   * What is new since last time, for the inbox scanner. Direct messages and group DMs from other people are all
   * kept; in channels only messages that @mention the owner. Bot and system messages and the owner's own are
   * skipped. Each call covers a bounded number of conversations and remembers where to continue.
   */
  async recent(account: IntegrationAccount, opts: RecentOptions = {}): Promise<RecentResult> {
    const now = (opts.now ?? (() => new Date()))();
    const me = await this.#call(account, 'auth.test', {}, true);
    const self = { id: String(me['user_id'] ?? ''), name: String(me['user'] ?? '') };
    const all = (await this.#conversations(account)).sort((a, b) => a.id.localeCompare(b.id));
    const max = opts.maxConversations ?? 60;
    const start = all.length ? (opts.state?.offset ?? 0) % all.length : 0;
    const chosen = all.length <= max ? all : [...all.slice(start), ...all.slice(0, start)].slice(0, max);
    const since = { ...(opts.state?.since ?? {}) };
    this.#nameProblem = undefined;
    const items: SlackItem[] = [];
    for (const c of chosen) {
      const kind = kindOf(c);
      const oldest = since[c.id] ?? String(Math.floor(now.getTime() / 1000) - (opts.firstLookSeconds ?? 86_400));
      let r: SlackResponse;
      try {
        r = await this.#call(account, 'conversations.history', { channel: c.id, oldest, limit: String(opts.maxPerConversation ?? 20) });
      } catch (e) {
        if (/slow down/i.test(e instanceof Error ? e.message : '')) break; // out of rate: continue next time from the same place
        continue; // a conversation that cannot be read is skipped
      }
      const msgs = ((r['messages'] as SlackMessage[] | undefined) ?? []).slice().sort((a, b) => Number(a.ts) - Number(b.ts));
      if (msgs.length) since[c.id] = msgs[msgs.length - 1]!.ts;
      else since[c.id] ??= oldest;
      const label = await this.#label(account, c);
      for (const m of msgs) {
        if (!m.user || m.bot_id || m.subtype || m.user === self.id || !(m.text ?? '').trim()) continue;
        const mentionsMe = (m.text ?? '').includes(`<@${self.id}>`);
        if ((kind === 'channel' || kind === 'private') && !mentionsMe) continue;
        items.push({ ref: `slack:${c.id}:${m.ts}`, conversationId: c.id, conversation: label, kind, fromId: m.user, from: await this.#userName(account, m.user), text: (m.text ?? '').replace(/\s+/g, ' ').slice(0, MAX_TEXT), ts: m.ts, mentionsMe });
      }
    }
    // People mentioned inside messages should read as names, not ids (a task title must never carry a raw user id).
    const mentioned = [...new Set(items.flatMap((i) => [...i.text.matchAll(/<@([A-Z0-9]+)>/g)].map((m) => m[1]!)))].filter((id) => id !== self.id).slice(0, 25);
    for (const id of mentioned) await this.#userName(account, id);
    const checked = chosen.length;
    const resolved = items.map((i) => ({ ...i, text: i.text.replace(/<@([A-Z0-9]+)>/g, (_m, id: string) => `@${this.#names.get(`${account.id}:${id}`) ?? (id === self.id ? 'me' : 'someone')}`) }));
    return { items: resolved, state: { since, offset: all.length ? (start + checked) % all.length : 0 }, conversationsChecked: checked, conversationsTotal: all.length, self, ...(this.#nameProblem ? { problems: [`Could not look up people's names, so they show as "someone": ${this.#nameProblem}`] } : {}) };
  }
}
