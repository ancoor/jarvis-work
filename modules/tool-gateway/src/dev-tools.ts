/**
 * Development task tools for chat (Module 09): see the coding tasks by id, ask about one, answer a question an
 * agent asked, and start a new one. Looking is a read. Replying and starting run Claude Code on the owner's
 * computer, so they are writes that always ask for approval (they are not in the auto-approve list).
 */
import type { ToolDef } from './gateway.ts';
import type { ToolHost, ToolResult } from './execute.ts';

export const DEV_TOOLS: ToolDef[] = [
  { id: 'dev.list_tasks', app: 'dev', name: 'List coding tasks', level: 'read', external: false },
  { id: 'dev.task_status', app: 'dev', name: 'Show one coding task by id', level: 'read', external: false },
  { id: 'dev.reply', app: 'dev', name: 'Answer or instruct a coding task by id', level: 'write', external: false },
  { id: 'dev.start_task', app: 'dev', name: 'Start a coding task in a saved repository', level: 'write', external: false },
];

/** What the tools need from the development service. Every method returns plain text for the model to relay. */
export interface DevPort {
  list(): Promise<string>;
  status(ref: string): Promise<string>;
  reply(ref: string, text: string): Promise<string>;
  start(input: { repo: string; title: string; instructions: string }): Promise<string>;
}

export class DevHost implements ToolHost {
  readonly #port: DevPort;
  constructor(port: DevPort) {
    this.#port = port;
  }

  async call(tool: ToolDef, _account: unknown, args: Record<string, unknown>): Promise<ToolResult> {
    const s = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '');
    try {
      switch (tool.id) {
        case 'dev.list_tasks': return { content: await this.#port.list() };
        case 'dev.task_status': return { content: await this.#port.status(s('id')) };
        case 'dev.reply': return { content: await this.#port.reply(s('id'), s('text')) };
        case 'dev.start_task': return { content: await this.#port.start({ repo: s('repo'), title: s('title'), instructions: s('instructions') }) };
        default: return { content: `Unknown tool ${tool.id}.`, isError: true };
      }
    } catch (e) {
      return { content: e instanceof Error ? e.message : String(e), isError: true };
    }
  }
}

/** Offered only when the message is about coding tasks: a job number like #128 or 'task 128' (or the old code #a3f9c2), worktrees, agents, pull requests, or "dev task". */
export function mentionsDev(text: string): boolean {
  return /(#\d{1,7}\b|\b(?:coding\s+)?(?:task|job)\s+#?\d{1,7}\b|#[0-9a-f]{6}\b|\bT-[0-9a-f]{6}\b|\btask\s+[0-9a-f]{6}\b|\b(dev(?:elopment)?|coding|code)\s+tasks?\b|\bworktrees?\b|\bpull\s+requests?\b|\bneeds?\s+(?:my\s+)?input\b|\bthe\s+agents?\b|\bmy\s+agents?\b|\brepos?\b|\brepositor(?:y|ies)\b)/i.test(text);
}
