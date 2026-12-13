/**
 * Gmail read tools (Phase 5, P5-06): search threads and read one thread. Read-only
 * (`gmail.readonly`), per chosen account, through the gateway. Output is plain text
 * for the caller to wrap as untrusted (email is written by other people).
 * `fetch` and the access-token source are injected so this is testable without Google.
 */
import type { IntegrationAccount, ToolDef } from './gateway.ts';
import type { ToolHost, ToolResult } from './execute.ts';

export const GMAIL_TOOLS: ToolDef[] = [
  { id: 'gmail.search', app: 'gmail', name: 'Search email', level: 'read', external: true },
  { id: 'gmail.read_thread', app: 'gmail', name: 'Read email thread', level: 'read', external: true },
];

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const MAX_BODY = 4000;
const MAX_MESSAGES = 10;

interface Part { mimeType?: string; body?: { data?: string }; parts?: Part[]; headers?: { name: string; value: string }[] }
interface Message { id: string; snippet?: string; payload?: Part; internalDate?: string; labelIds?: string[] }

const decode = (data: string): string => Buffer.from(data, 'base64url').toString('utf8');

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

/** The readable body: prefer text/plain, fall back to stripped HTML, then the snippet. */
export function extractBody(part: Part | undefined, snippet = ''): string {
  const found: { plain?: string; html?: string } = {};
  const walk = (p: Part | undefined): void => {
    if (!p) return;
    if (p.body?.data) {
      if (p.mimeType === 'text/plain' && found.plain === undefined) found.plain = decode(p.body.data);
      else if (p.mimeType === 'text/html' && found.html === undefined) found.html = decode(p.body.data);
    }
    for (const c of p.parts ?? []) walk(c);
  };
  walk(part);
  const text = found.plain ?? (found.html !== undefined ? htmlToText(found.html) : snippet);
  return text.trim();
}

const header = (m: Message, name: string): string =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value.replace(/[\r\n]+/g, ' ') ?? '';

export function formatMessage(m: Message): string {
  let body = extractBody(m.payload, m.snippet);
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}\n[truncated]`;
  return `From: ${header(m, 'From')}\nTo: ${header(m, 'To')}\nDate: ${header(m, 'Date')}\nSubject: ${header(m, 'Subject')}\n\n${body}`;
}

/** One email the scanner may turn into a task. */
export interface MailItem {
  ref: string;
  conversationId: string;
  conversation: string;
  kind: 'email';
  fromId: string;
  from: string;
  text: string;
  /** Seconds since 1970, as a string (the same shape as a Slack ts). */
  ts: string;
  /** The owner is a direct recipient (To), not only on Cc or a list. */
  mentionsMe: boolean;
}

export interface MailScanState { since: Record<string, string>; offset: number }

export interface MailRecent { items: MailItem[]; state: MailScanState; self: { id: string; name: string }; conversationsChecked: number; conversationsTotal: number }

const BULK_SENDER = /(^|[<\s])(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|bounce|newsletter|marketing|updates?)@/i;
const MAIL_BODY_CHARS = 1500;

/** The part of a reply that is new: drops quoted history ("> ...") and everything after an "On ... wrote:" line. */
export function newPartOfMail(body: string): string {
  const lines: string[] = [];
  for (const line of body.split('\n')) {
    if (/^\s*On .{5,200}wrote:\s*$/i.test(line) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^From:\s.+\sSent:\s/i.test(line)) break;
    if (/^\s*>/.test(line)) continue;
    lines.push(line);
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export interface GmailHostOptions {
  /** A fresh access token for the signed-in account (refresh handled by the caller). */
  accessToken: (accountId: string) => Promise<string>;
  fetch?: typeof fetch;
}

export class GmailHost implements ToolHost {
  readonly #o: GmailHostOptions;

  constructor(options: GmailHostOptions) {
    this.#o = options;
  }

  async #get(account: IntegrationAccount, path: string): Promise<unknown> {
    const token = await this.#o.accessToken(account.id);
    const res = await (this.#o.fetch ?? fetch)(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string } };
      const why = [body.error?.status, body.error?.message].filter(Boolean).join(': ').slice(0, 300);
      const hint = res.status === 401 ? ' Sign in again from Connections.' : res.status === 403 ? ' Check that the Gmail API is enabled for your Google project and that you allowed read access when signing in.' : '';
      throw new Error(`Gmail refused the request (${res.status}${why ? `, ${why}` : ''}).${hint}`);
    }
    return res.json();
  }

  async call(tool: ToolDef, account: IntegrationAccount | undefined, args: Record<string, unknown>): Promise<ToolResult> {
    if (!account) return { content: 'Choose a Gmail account first.', isError: true };
    try {
      if (tool.id === 'gmail.search') return await this.#search(account, args);
      if (tool.id === 'gmail.read_thread') return await this.#readThread(account, args);
      return { content: `Unknown Gmail tool ${tool.id}.`, isError: true };
    } catch (e) {
      return { content: e instanceof Error ? e.message : String(e), isError: true };
    }
  }

  /**
   * What is new in the inbox since last time, for the task scanner. Promotions, social, forum and update mail, bulk senders
   * (no-reply, notifications, list mail) and the owner's own messages are skipped. Each call reads at most `max` messages.
   */
  async recent(account: IntegrationAccount, opts: { state?: MailScanState; firstLookSeconds?: number; max?: number; now?: () => Date } = {}): Promise<MailRecent> {
    const nowSec = Math.floor((opts.now ?? (() => new Date()))().getTime() / 1000);
    const sinceSec = Number(opts.state?.since['inbox'] ?? nowSec - (opts.firstLookSeconds ?? 86_400));
    const profile = (await this.#get(account, '/profile')) as { emailAddress?: string };
    const self = (profile.emailAddress ?? '').toLowerCase();
    const list = (await this.#get(account, `/messages?${new URLSearchParams({ q: `in:inbox -category:promotions -category:social -category:forums -category:updates after:${sinceSec}`, maxResults: String(opts.max ?? 30) })}`)) as { messages?: { id: string }[] };
    const items: MailItem[] = [];
    let newest = sinceSec;
    for (const ref of list.messages ?? []) {
      const m = (await this.#get(account, `/messages/${encodeURIComponent(ref.id)}?format=full`)) as Message;
      const sec = Math.floor(Number(m.internalDate ?? 0) / 1000);
      if (sec > newest) newest = sec;
      if (sec <= sinceSec) continue; // the 'after:' search is inclusive of that second
      const from = header(m, 'From');
      const addr = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
      if (!from || addr === self || (m.labelIds ?? []).includes('SENT') || BULK_SENDER.test(from)) continue;
      if (header(m, 'List-Unsubscribe') || /bulk|list|junk/i.test(header(m, 'Precedence')) || /auto-/i.test(header(m, 'Auto-Submitted'))) continue;
      const body = newPartOfMail(extractBody(m.payload, m.snippet)).slice(0, MAIL_BODY_CHARS);
      if (!body) continue;
      const subject = header(m, 'Subject') || '(no subject)';
      items.push({
        ref: `gmail:${m.id}`, conversationId: 'inbox', conversation: `Email: ${subject.slice(0, 80)}`, kind: 'email', fromId: addr,
        from: from.replace(/<[^>]*>/, '').replace(/"/g, '').trim() || addr, text: `Subject: ${subject}\n${body}`, ts: String(sec),
        mentionsMe: header(m, 'To').toLowerCase().includes(self),
      });
    }
    items.sort((a, b) => Number(a.ts) - Number(b.ts));
    return { items, state: { since: { inbox: String(newest) }, offset: 0 }, self: { id: self, name: self }, conversationsChecked: 1, conversationsTotal: 1 };
  }

  async #search(account: IntegrationAccount, args: Record<string, unknown>): Promise<ToolResult> {
    const query = typeof args['query'] === 'string' ? args['query'] : '';
    const max = Math.min(Math.max(Number(args['maxResults'] ?? 10) || 10, 1), 20);
    const list = (await this.#get(account, `/threads?${new URLSearchParams({ q: query, maxResults: String(max) })}`)) as { threads?: { id: string }[] };
    const threads = list.threads ?? [];
    if (threads.length === 0) return { content: 'No matching email.' };
    const lines: string[] = [];
    for (const t of threads) {
      const th = (await this.#get(account, `/threads/${encodeURIComponent(t.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)) as { id: string; messages?: Message[] };
      const first = th.messages?.[0];
      if (!first) continue;
      lines.push(`[${th.id}] ${header(first, 'Date')} | ${header(first, 'From')} | ${header(first, 'Subject')} | ${(first.snippet ?? '').slice(0, 160)}`);
    }
    return { content: lines.join('\n') };
  }

  async #readThread(account: IntegrationAccount, args: Record<string, unknown>): Promise<ToolResult> {
    const id = typeof args['threadId'] === 'string' ? args['threadId'] : '';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { content: 'threadId is missing or malformed.', isError: true };
    const th = (await this.#get(account, `/threads/${encodeURIComponent(id)}?format=full`)) as { messages?: Message[] };
    const messages = (th.messages ?? []).slice(0, MAX_MESSAGES);
    if (messages.length === 0) return { content: 'That thread is empty.' };
    return { content: messages.map(formatMessage).join('\n\n-----\n\n') };
  }
}

/** Sends each tool to the host for its app; anything else goes to the fallback. */
export function routeHosts(byApp: Record<string, ToolHost>, fallback: ToolHost): ToolHost {
  return { call: (tool, account, args) => (byApp[tool.app] ?? fallback).call(tool, account, args) };
}
