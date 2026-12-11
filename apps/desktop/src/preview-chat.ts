/**
 * Sample chats for the design preview: ?screen=chat&cc=<state>. Only used by the preview, never by the app.
 *   (none)        no chat yet (the empty state)       ready        a resumed chat with two handoffs and 100 messages
 *   loading       the first load never answers         error        the first load fails
 *   older-slow    the next older page never answers    older-error  the next older page fails once, then works
 *   fresh         a chat with a single part            private      a Private chat          handoff  a chat whose part was handed off
 *   compact       the next send compacts the chat first (&compactms=<ms> sets how long the summary takes)
 *   mem-calm | mem-info | mem-warn | mem-full | mem-loading | mem-unknown | mem-disabled | mem-switch   the chat memory meter at each level and state
 *   mem-compact (Compact now works after 6 s, &compactms=<ms>) | mem-compact-fail (500) | mem-compact-busy (409)
 *   chats-many (70 chats) | chats-error | chats-more-error | chats-slow   variations of the Chats list (the list also shows with ready, fresh, private)
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ApiError } from './api.ts';
const q = () => new URLSearchParams(location.search);
const cc = () => q().get('cc') ?? '';
const now = Date.now();
const H = 3_600_000;
const never = () => new Promise<never>(() => {});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const TOPICS = ['the flights to Stuttgart', 'the hotel near the venue', 'the Thursday dinner booking', 'my packing list', 'the airport transfer', 'the agenda for day one', 'the slides for the keynote', 'the budget for the trip', 'the visa letter', 'the train back on Sunday', 'the notes from the planning call', 'the expense report', 'the calendar for next week', 'the invoice from the venue', 'the speaker introductions', 'the seating plan', 'the catering order', 'the press release draft', 'the follow-up emails', 'the feedback survey', 'the travel insurance', 'the rental car', 'the meeting room', 'the demo script', 'the parking permit', 'the team photo', 'the taxi receipts', 'the wifi details', 'the dress code', 'the weather on Friday', 'the badge pickup', 'the vegetarian options', 'the printed handouts', 'the video call on Monday', 'the translation of the brochure', 'the room upgrade', 'the late checkout', 'the museum visit', 'the gift for the host', 'the thank-you notes', 'the reimbursement form', 'the roaming plan', 'the charger adapter', 'the backup laptop', 'the lunch on Friday', 'the shuttle times', 'the guest list', 'the welcome message', 'the photo permissions', 'the closing remarks'];
const SUMMARY = 'The owner is planning a two-day trip to Stuttgart. A flight on Friday at 07:10 was chosen and added to the calendar. Open questions: hotel near the venue, and whether the Thursday dinner needs a booking.\n\nPreferences noted: direct flights, aisle seat, no checked luggage.';

interface Item { id: string; conversationId: string; role: string; content: { type: string; text?: string }[]; createdAt: string; kind?: string; meta?: Record<string, unknown> }
const text = (i: number): string => {
  const t = TOPICS[Math.floor(i / 2) % TOPICS.length]!;
  return i % 2 === 0 ? `Can you check ${t}?` : `Yes. I looked at ${t}: it is sorted, and I added a reminder so nothing slips.`;
};
const row = (i: number, conversationId: string, at: number): Item => ({ id: `m${i}`, conversationId, role: i % 2 === 0 ? 'user' : 'assistant', content: [{ type: 'text', text: text(i) }], createdAt: new Date(at).toISOString() });

/** 100 messages over three parts, oldest first: part 1 (0-39), a handoff, part 2 (40-95), a handoff, part 3 (96-99) with one model change. */
function bigChain(): Item[] {
  const items: Item[] = [];
  const start = now - 6 * 24 * H;
  let t = start;
  const step = (6 * 24 * H - 10 * 60_000) / 104;
  for (let i = 0; i < 100; i++) {
    const part = i < 40 ? 'cv1' : i < 96 ? 'cv2' : 'cv3';
    if (i === 40 || i === 96) { t += step; items.push({ id: `h${i}`, conversationId: part, role: 'system', kind: 'handoff', content: [{ type: 'text', text: 'handoff' }], createdAt: new Date(t).toISOString(), meta: { summary: SUMMARY, reason: 'context_full' } }); }
    if (i === 97) { t += step; items.push({ id: 'mk1', conversationId: part, role: 'system', kind: 'model_changed', content: [{ type: 'text', text: 'Switched to Smart. Continuing from where we were.' }], createdAt: new Date(t).toISOString() }); }
    t += step;
    items.push(row(i, part, t));
  }
  return items;
}
const small = (id: string, n: number): Item[] => Array.from({ length: n }, (_, i) => row(i, id, now - (n - i) * 40 * 60_000 - 26 * H));

let curId = 'cv3';
let olderFailed = false;
const isBig = (id: string) => id === 'cv1' || id === 'cv2' || id === 'cv3';
const itemsFor = (id: string): Item[] => (isBig(id) ? bigChain() : small(id, 8));
const LIST = [
  { id: 'cv3', title: 'Plan for the Stuttgart trip', preview: 'Can you list the flights from Berlin to Stuttgart on Friday?', parts: 3, messages: 100, privateChat: false, ago: 0.2 },
  { id: 'ch2', title: 'Weekly review notes', preview: 'Summarise what moved this week and what is stuck.', parts: 1, messages: 8, privateChat: false, ago: 27 },
  { id: 'ch3', title: 'Private budget thinking', preview: 'Which subscriptions am I paying for twice?', parts: 2, messages: 31, privateChat: true, ago: 52 },
  { id: 'ch4', title: 'A very long title that goes on and on about the quarterly planning offsite agenda and everything we still need to decide', preview: 'Draft an agenda with time boxes and owners for each topic, and flag anything that needs a pre-read.', parts: 1, messages: 12, privateChat: false, ago: 120 },
  { id: 'ch5', title: 'Untitled chat', preview: '', parts: 1, messages: 2, privateChat: false, ago: 400 },
  { id: 'ch6', title: 'Release checklist', preview: 'What is left before the Thursday release?', parts: 1, messages: 14, privateChat: false, ago: 900 },
];
const listItem = (c: (typeof LIST)[number], i = 0) => ({ id: c.id + (i ? `-${i}` : ''), title: c.title + (i ? ` ${i}` : ''), preview: c.preview, startedAt: new Date(now - (c.ago + 5) * H).toISOString(), lastActivityAt: new Date(now - (c.ago + i * 8) * H).toISOString(), parts: c.parts, messages: c.messages, privateChat: c.privateChat });

/** Chat memory: used / usable / window, in tokens, per fixture state. Every other state shows a calm chat. */
const MEM: Record<string, number> = { 'mem-info': 70_000, 'mem-warn': 88_000, 'mem-full': 107_000 };
let compacted = false;
let modelSwitched = false;
/** The preview's model picker calls this when the owner picks another model (mem-switch then answers with a smaller window). */
export function noteModelSwitch(): void { modelSwitched = true; }
const calls = (): { context: number; compact: number } => { const w = window as any; return (w.__ccCalls ??= { context: 0, compact: 0 }); };

export const chatFixtures: Record<string, (a: any[]) => unknown> = {
  chatContext: async () => {
    const c = cc();
    calls().context++;
    if (c === 'mem-loading') { await wait(4500); }
    if (c === 'mem-unknown') { await wait(150); throw new ApiError(500, 'boom'); }
    if (c === 'mem-switch' && modelSwitched) {
      await wait(250);
      return { windowTokens: 32_000, usableTokens: 28_000, usedTokens: 48_000, ratio: 1, handoffAt: 0.75, modelId: 'fast', modelLabel: 'Fast', estimated: true, canHandOff: true };
    }
    const used = compacted ? 6_000 : MEM[c] ?? 48_000;
    const usable = 110_000;
    return { windowTokens: 128_000, usableTokens: usable, usedTokens: used, ratio: used / usable, handoffAt: 0.75, modelId: 'smart', modelLabel: 'Smart', estimated: true, canHandOff: c !== 'mem-disabled', ...(c === 'mem-disabled' ? { cannotHandOffReason: 'nothing_to_summarize' } : {}) };
  },
  compactChat: async () => {
    const c = cc();
    calls().compact++;
    await wait(c === 'mem-compact' ? Number(q().get('compactms') ?? 6000) : 400);
    if (c === 'mem-compact-fail') throw new ApiError(500, 'internal error');
    if (c === 'mem-compact-busy') throw new ApiError(409, '{"error":"conflict","code":"busy"}');
    compacted = true;
    return { conversationId: 'cv4', summary: SUMMARY, reason: 'manual', at: new Date().toISOString() };
  },
  chatCurrent: async () => {
    const c = cc();
    if (c === 'loading') return never();
    if (c === 'error') throw new Error('offline');
    if (c === '' || c === 'empty') return { conversationId: null, startedAt: null, segmentStartedAt: null, origin: null, segments: 0, messages: 0, privateChat: false, workspaceStartedAt: null };
    if (c === 'fresh' || c === 'private' || !isBig(curId)) {
      const own = curId !== 'cv3';
      return { conversationId: own ? curId : 'cv1', startedAt: new Date(now - 30 * H).toISOString(), segmentStartedAt: new Date(now - 30 * H).toISOString(), origin: 'fresh', segments: 1, messages: own ? 8 : 12, privateChat: c === 'private' || curId === 'ch3', workspaceStartedAt: null };
    }
    const items = bigChain();
    const part = items.find((i) => i.id === 'h96')!;
    return { conversationId: 'cv3', startedAt: items[0]!.createdAt, segmentStartedAt: part.createdAt, origin: 'handoff', handoff: { at: part.createdAt, reason: 'context_full', summary: SUMMARY }, segments: 3, messages: 100, privateChat: false, workspaceStartedAt: null };
  },
  chatHistory: async (a: any[]) => {
    const id = a[0] as string;
    const o = a[1] ?? {};
    const c = cc();
    const all = c === 'fresh' || c === 'private' ? small('cv1', 12) : itemsFor(id);
    const end = o.before ? Number(o.before) : all.length;
    if (o.before) {
      if (c === 'older-slow') return never();
      if (c === 'older-error' && !olderFailed) { olderFailed = true; await wait(150); throw new Error('offline'); }
      await wait(120);
    }
    if (q().get('ccopen') === 'slow' && !isBig(id)) await wait(4000);
    const start = Math.max(0, end - 30);
    return { items: all.slice(start, end), nextBefore: start > 0 ? String(start) : null, chatStartedAt: start === 0 ? all[0]!.createdAt : null };
  },
  chats: async (a: any[]) => {
    const c = cc();
    const o = a[1] ?? {};
    if (c === 'chats-slow') return never();
    if (c === 'chats-error') throw new Error('offline');
    if (c === '' || c === 'empty' || c === 'loading' || c === 'error') return { items: [], nextBefore: null };
    if (c === 'chats-many') {
      const page = o.before ? Number(o.before) : 0;
      if (page > 0 && q().get('ccmore') === 'error') throw new Error('offline');
      if (page > 0) await wait(q().get('ccmore') === 'slow' ? 60_000 : 150);
      const items = Array.from({ length: 30 }, (_, i) => listItem(LIST[(page + i) % LIST.length]!, page + i));
      return { items, nextBefore: page + 30 < 70 ? String(page + 30) : null };
    }
    return { items: LIST.map((x) => listItem(x)), nextBefore: null };
  },
  openChat: async (a: any[]) => { curId = a[0]; return {}; },
};

/** A send that first compacts the chat (?cc=compact): handoff_started, a pause while the summary is written, then handoff. */
export function withCompaction(send: (a: any[]) => AsyncGenerator<unknown>): (a: any[]) => AsyncGenerator<unknown> {
  return async function* (a: any[]) {
    if (cc() === 'compact') {
      yield { type: 'handoff_started' };
      await wait(Number(q().get('compactms') ?? 6000));
      yield { type: 'handoff', conversationId: 'cv4', summary: SUMMARY, reason: 'context_full', at: new Date().toISOString() };
    }
    yield* send(a);
  };
}
