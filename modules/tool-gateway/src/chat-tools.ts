/**
 * The chat tool loop (Phase 5, P5-08b). Works with any model, because it uses a plain
 * text protocol instead of provider-specific tool calling: the model answers with one
 * `<tool_call>{"tool": "...", "args": {...}}</tool_call>`, we run it through the gateway,
 * show the result back inside an untrusted-data block, and ask again. Pure: the model
 * call and the gateway are injected, so the safety rules are testable without either.
 *
 * Safety (spec Module 17): tool output is wrapped as untrusted and recorded in the taint
 * tracker, and every later call passes those sources to the gateway so writes need approval.
 * A tool call inside tool output is ignored: only the model's own reply is parsed, and a
 * hard step limit stops loops.
 */
import type { ExecuteResult } from './execute.ts';
import type { ToolDef } from './gateway.ts';
import { TaintTracker, UNTRUSTED_NOTICE, wrapUntrusted } from './untrusted.ts';

const CALL_RE = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/;

export interface ToolCall {
  toolId: string;
  args: Record<string, unknown>;
}

/** The first well-formed tool call in the model's reply, or undefined. */
export function parseToolCall(text: string, known: readonly string[]): ToolCall | undefined {
  const m = CALL_RE.exec(text);
  if (!m) return undefined;
  try {
    const j = JSON.parse(m[1]!) as { tool?: unknown; args?: unknown };
    if (typeof j.tool !== 'string' || !known.includes(j.tool)) return undefined;
    const args = j.args && typeof j.args === 'object' && !Array.isArray(j.args) ? (j.args as Record<string, unknown>) : {};
    return { toolId: j.tool, args };
  } catch {
    return undefined;
  }
}

const ARGS_HELP: Record<string, string> = {
  'gmail.search': '{"query": "Gmail search, e.g. from:sam newer_than:7d", "maxResults": 5}',
  'gmail.read_thread': '{"threadId": "id from a search result"}',
  'slack.list_channels': '{}',
  'slack.read_channel': '{"channel": "#general or DM with Priya", "limit": 15}',
  'slack.post_message': '{"channel": "#general", "text": "message to post"}',
  'dev.list_tasks': '{}',
  'dev.task_status': '{"id": "the coding job number, such as 128 (a request about task 128 or #128 means 128)"}',
  'dev.reply': '{"id": "the coding job number, such as 128", "text": "the answer or instruction for that task"}',
  'dev.start_task': '{"repo": "name of a saved repository", "title": "short title", "instructions": "what to build and how to know it works"}',
  'tasks.list': '{}',
  'tasks.create': '{"title": "short task, in the user\'s words", "dueAt": "optional ISO date-time (work out the date from what they said)", "priority": "low|normal|high", "notes": "optional detail"}',
  'tasks.suggest': '{"title": "short task", "dueAt": "optional ISO date-time", "priority": "low|normal|high"}',
  'calendar.list_events': '{"from": "optional ISO date-time, default now", "to": "optional ISO date-time, default 7 days after from", "maxResults": 15}',
};

/** Added to the system prompt when tools are available. */
export function toolPrompt(tools: readonly ToolDef[]): string {
  const list = tools.map((t) => `- ${t.id}: ${t.name}. args ${ARGS_HELP[t.id] ?? '{}'}`).join('\n');
  return [
    'You can use tools to look things up for the user. To use one, reply with ONLY this and nothing else:',
    '<tool_call>{"tool": "<id>", "args": {...}}</tool_call>',
    'Use at most one tool per reply. You will then receive the result and can answer or use another tool. Only use a tool when the user asks for something it can answer.',
    'Tools:',
    list,
    UNTRUSTED_NOTICE,
  ].join('\n');
}

export type Turn = { role: 'user' | 'assistant'; text: string };

export type ToolLoopResult =
  | { kind: 'answer'; text: string; usedTools: string[]; tainted: boolean; sources: string[] }
  | { kind: 'needs_approval'; text: string; approvalId: string; usedTools: string[]; tainted: boolean; sources: string[] };

export interface ToolLoopOptions {
  tools: readonly ToolDef[];
  /** Ask the model, given the conversation so far. */
  ask: (turns: Turn[]) => Promise<string>;
  /** Run one tool call through the gateway with the current untrusted sources. */
  run: (call: ToolCall, untrustedSources: readonly string[]) => Promise<ExecuteResult>;
  /** Called as each tool starts (for a status line in the chat). */
  onTool?: (toolId: string) => void;
  turns: Turn[];
  taint?: TaintTracker;
  maxSteps?: number;
}

const describe = (tools: readonly ToolDef[], id: string): string => tools.find((t) => t.id === id)?.name ?? id;

export async function runToolLoop(o: ToolLoopOptions): Promise<ToolLoopResult> {
  const taint = o.taint ?? new TaintTracker();
  const known = o.tools.map((t) => t.id);
  const turns = [...o.turns];
  const used: string[] = [];
  const max = o.maxSteps ?? 4;
  const done = (text: string): ToolLoopResult => ({ kind: 'answer', text, usedTools: used, tainted: taint.tainted, sources: taint.sources() });

  for (let step = 0; step < max; step++) {
    const reply = await o.ask(turns);
    const call = parseToolCall(reply, known);
    if (!call) return done(reply.replace(CALL_RE, '').trim() || reply.trim());

    o.onTool?.(call.toolId);
    used.push(call.toolId);
    const r = await o.run(call, taint.sources());
    turns.push({ role: 'assistant', text: `<tool_call>${JSON.stringify({ tool: call.toolId, args: call.args })}</tool_call>` });

    if (r.kind === 'ok') {
      taint.add(r.source);
      turns.push({ role: 'user', text: `Result of ${call.toolId}:\n${wrapUntrusted({ source: r.source, text: r.content })}` });
    } else if (r.kind === 'needs_approval') {
      const text = `I need your approval before I can do that (${describe(o.tools, call.toolId)}). Open Approvals to review it. Nothing has been done yet.`;
      return { kind: 'needs_approval', text, approvalId: r.approvalId, usedTools: used, tainted: taint.tainted, sources: taint.sources() };
    } else {
      const why =
        r.kind === 'denied' ? `was not allowed: ${r.reason}`
        : r.kind === 'choose_account' ? `needs the user to choose an account (${r.candidates.map((c) => c.label).join(', ')}); ask which one`
        : r.kind === 'rate_limited' ? 'was rate limited; try again shortly'
        : `failed: ${r.message}`;
      turns.push({ role: 'user', text: `The tool ${call.toolId} ${why}. Explain this to the user plainly.` });
    }
  }
  // Out of steps: ask once more without allowing another call.
  turns.push({ role: 'user', text: 'Stop using tools now and answer with what you have.' });
  const last = await o.ask(turns);
  return done(last.replace(CALL_RE, '').trim());
}
