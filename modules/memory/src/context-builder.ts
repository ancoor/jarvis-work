/**
 * Context engineering (spec Module 19). Assembles one model call inside a token
 * budget. The system prompt and tool definitions form a stable prefix kept
 * byte-identical between calls so provider prompt caching and local KV-cache
 * reuse hit. Remaining budget is allocated by priority; optional sections are
 * dropped lowest-priority first, retrieved lists trimmed from the lowest rank,
 * and tool results truncated rather than dropped.
 */

export interface ContextMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
}

export interface RetrievedItem {
  id: string;
  text: string;
  /** Higher is more relevant; used to decide what to keep. */
  score: number;
}

export interface ToolResultItem {
  id: string;
  text: string;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ContextInput {
  system: string;
  tools?: ToolDef[];
  taskInstructions?: string;
  rollingSummary?: string;
  /** Oldest → newest. The newest are kept when the window is tight. */
  messages: ContextMessage[];
  memories?: RetrievedItem[];
  documents?: RetrievedItem[];
  toolResults?: ToolResultItem[];
  contextWindow: number;
  /** Tokens reserved for the model's output. Default 1024. */
  outputReservation?: number;
}

export interface ContextOptions {
  countTokens: (text: string) => number;
  memoryBudgetTokens?: number;
  documentBudgetTokens?: number;
  toolResultBudgetTokens?: number;
}

export type SectionKind = 'system' | 'task' | 'summary' | 'memories' | 'documents' | 'conversation' | 'tool_results';

export interface Section {
  kind: SectionKind;
  text: string;
  tokens: number;
}

export interface BuiltContext {
  sections: Section[];
  stablePrefixText: string;
  totalTokens: number;
  breakdown: Record<string, number>;
  dropped: { kind: SectionKind; id?: string }[];
  truncated: { id: string }[];
}

/** Section order in the final prompt, and the order sections are DROPPED (reverse priority). */
const SECTION_ORDER: SectionKind[] = ['system', 'task', 'summary', 'memories', 'documents', 'conversation', 'tool_results'];
const DROP_ORDER: SectionKind[] = ['documents', 'memories', 'summary', 'tool_results', 'task'];

export function buildContext(input: ContextInput, options: ContextOptions): BuiltContext {
  const count = options.countTokens;
  const reservation = input.outputReservation ?? 1024;
  const budget = input.contextWindow - reservation;

  const dropped: BuiltContext['dropped'] = [];
  const truncated: BuiltContext['truncated'] = [];

  // Stable prefix: system + tools, always present and never trimmed.
  const toolsText = input.tools && input.tools.length > 0 ? renderTools(input.tools) : '';
  const stablePrefixText = toolsText ? `${input.system}\n\n${toolsText}` : input.system;
  const systemTokens = count(stablePrefixText);
  if (systemTokens > budget) {
    throw new Error(`system prompt (+tools) is ${systemTokens} tokens and exceeds the available budget of ${budget}`);
  }

  // Build candidate sections with their natural (full) token cost.
  const candidates = new Map<SectionKind, Section>();
  candidates.set('system', { kind: 'system', text: stablePrefixText, tokens: systemTokens });

  if (input.taskInstructions) candidates.set('task', section('task', input.taskInstructions, count));
  if (input.rollingSummary) candidates.set('summary', section('summary', input.rollingSummary, count));

  if (input.memories?.length) {
    const sec = packRetrieved('memories', input.memories, count, options.memoryBudgetTokens, dropped);
    if (sec) candidates.set('memories', sec);
  }
  if (input.documents?.length) {
    const sec = packRetrieved('documents', input.documents, count, options.documentBudgetTokens, dropped);
    if (sec) candidates.set('documents', sec);
  }
  if (input.toolResults?.length) {
    candidates.set('tool_results', packToolResults(input.toolResults, count, options.toolResultBudgetTokens, truncated));
  }

  // Conversation: keep newest messages that fit; it always has top-after-system priority.
  const conversationSection = packConversation(input.messages, count, (used) => budget - used);

  // Fit everything: system is fixed; drop optional sections by DROP_ORDER until we fit.
  let used = () => [...candidates.values()].reduce((n, s) => n + s.tokens, 0) + (convoIncluded ? conversationSection.tokens : 0);
  let convoIncluded = true;

  // First, make room for at least the system + newest conversation line.
  const fits = () => used() <= budget;

  for (const kind of DROP_ORDER) {
    if (fits()) break;
    if (candidates.has(kind)) {
      candidates.delete(kind);
      dropped.push({ kind });
    }
  }

  // If still over budget, trim the conversation (drop oldest messages).
  if (!fits()) {
    const room = budget - [...candidates.values()].reduce((n, s) => n + s.tokens, 0);
    const trimmed = packConversation(input.messages, count, () => room, dropped);
    conversationSection.text = trimmed.text;
    conversationSection.tokens = trimmed.tokens;
    if (trimmed.tokens === 0) {
      convoIncluded = false;
    }
  }

  // Assemble in display order.
  const sections: Section[] = [];
  for (const kind of SECTION_ORDER) {
    if (kind === 'conversation') {
      if (convoIncluded && conversationSection.tokens > 0) sections.push(conversationSection);
    } else if (candidates.has(kind)) {
      sections.push(candidates.get(kind)!);
    }
  }

  const breakdown: Record<string, number> = {};
  for (const s of sections) breakdown[s.kind] = (breakdown[s.kind] ?? 0) + s.tokens;
  const totalTokens = sections.reduce((n, s) => n + s.tokens, 0);

  return { sections, stablePrefixText, totalTokens, breakdown, dropped, truncated };
}

function section(kind: SectionKind, text: string, count: (s: string) => number): Section {
  return { kind, text, tokens: count(text) };
}

function renderTools(tools: ToolDef[]): string {
  return 'Tools:\n' + tools.map((t) => `- ${t.name}: ${t.description} ${JSON.stringify(t.inputSchema)}`).join('\n');
}

/** Keep highest-score items until the per-section budget is hit. */
function packRetrieved(
  kind: 'memories' | 'documents',
  items: RetrievedItem[],
  count: (s: string) => number,
  budgetTokens: number | undefined,
  dropped: BuiltContext['dropped'],
): Section | undefined {
  const ordered = [...items].sort((a, b) => b.score - a.score);
  const cap = budgetTokens ?? Infinity;
  const kept: string[] = [];
  let tokens = 0;
  for (const item of ordered) {
    const line = `- ${item.text}`;
    const t = count(line);
    if (tokens + t > cap) {
      dropped.push({ kind, id: item.id });
      continue;
    }
    kept.push(line);
    tokens += t;
  }
  if (kept.length === 0) return undefined;
  const header = kind === 'memories' ? 'Relevant memory:' : 'Relevant documents:';
  const text = `${header}\n${kept.join('\n')}`;
  return { kind, text, tokens: count(text) };
}

function packToolResults(items: ToolResultItem[], count: (s: string) => number, budgetTokens: number | undefined, truncated: BuiltContext['truncated']): Section {
  const headerTokens = count('Tool results:');
  const cap = budgetTokens ?? Infinity;
  const bodyCap = cap === Infinity ? Infinity : Math.max(1, cap - headerTokens);
  const perItem = bodyCap === Infinity ? Infinity : Math.max(1, Math.floor(bodyCap / items.length));
  const lines = items.map((item) => {
    if (count(item.text) <= perItem) return item.text;
    truncated.push({ id: item.id });
    return truncateToTokens(item.text, perItem, count) + ' …(truncated)';
  });
  const text = `Tool results:\n${lines.join('\n')}`;
  return { kind: 'tool_results', text, tokens: count(text) };
}

function packConversation(
  messages: ContextMessage[],
  count: (s: string) => number,
  roomFor: (usedSoFar: number) => number,
  dropped?: BuiltContext['dropped'],
): Section {
  const room = roomFor(0);
  const kept: ContextMessage[] = [];
  let tokens = 0;
  // Walk newest → oldest, keep while there is room.
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    const line = `${m.role}: ${m.content}`;
    const t = count(line);
    if (tokens + t > room) {
      if (dropped) for (let j = i; j >= 0; j--) dropped.push({ kind: 'conversation', id: String(j) });
      break;
    }
    kept.unshift(m);
    tokens += t;
  }
  const text = kept.map((m) => `${m.role}: ${m.content}`).join('\n');
  return { kind: 'conversation', text, tokens: count(text) };
}

function truncateToTokens(text: string, maxTokens: number, count: (s: string) => number): string {
  const words = text.split(/\s+/);
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (count(words.slice(0, mid).join(' ')) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return words.slice(0, lo).join(' ');
}
