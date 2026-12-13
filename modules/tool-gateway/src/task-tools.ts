/**
 * Task tools for chat (Phase 5, P5-09): list open tasks and suggest a new one. Local, no account.
 * A suggestion is stored as an AI-suggested task the owner must accept; because it is a write,
 * the gateway still asks for approval whenever untrusted content was read first.
 */
import type { ToolDef } from './gateway.ts';
import type { ToolHost, ToolResult } from './execute.ts';

export const TASK_TOOLS: ToolDef[] = [
  { id: 'tasks.list', app: 'tasks', name: 'List tasks', level: 'read', external: false },
  { id: 'tasks.create', app: 'tasks', name: 'Add a task the user asked for (any kind of task: errands, calls, personal, work; not only coding)', level: 'write', external: false },
  { id: 'tasks.suggest', app: 'tasks', name: 'Suggest a task of your own idea for the user to accept', level: 'write', external: false },
];
/** Tool ids safe to run without asking while nothing untrusted has been read. */
export const TASK_AUTO_APPROVE: readonly string[] = ['tasks.create', 'tasks.suggest'];

/** What the tools need from the task service, so this module does not depend on it. */
export interface TasksPort {
  open(): Promise<{ title: string; dueAt?: string; priority: string; confirmed: boolean }[]>;
  suggest(input: { title: string; dueAt?: string; priority?: string; notes?: string }): Promise<void>;
  /** A task the owner asked for: it counts at once (no accepting step). `workspaceId` is the workspace the chat is in. */
  create(input: { title: string; dueAt?: string; priority?: string; notes?: string; workspaceId?: string }): Promise<void>;
}

export class TasksHost implements ToolHost {
  readonly #port: TasksPort;
  constructor(port: TasksPort) {
    this.#port = port;
  }

  async call(tool: ToolDef, _account: unknown, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      if (tool.id === 'tasks.list') {
        const open = await this.#port.open();
        if (open.length === 0) return { content: 'No open tasks.' };
        return { content: open.slice(0, 50).map((t) => `${t.title} | priority ${t.priority}${t.dueAt ? ` | due ${t.dueAt}` : ''}${t.confirmed ? '' : ' | suggested, not yet accepted'}`).join('\n') };
      }
      if (tool.id === 'tasks.create') {
        const title = typeof args['title'] === 'string' ? args['title'] : '';
        await this.#port.create({
          title,
          ...(typeof args['dueAt'] === 'string' ? { dueAt: args['dueAt'] } : {}),
          ...(typeof args['priority'] === 'string' ? { priority: args['priority'] } : {}),
          ...(typeof args['notes'] === 'string' ? { notes: args['notes'] } : {}),
          ...(typeof args['workspaceId'] === 'string' ? { workspaceId: args['workspaceId'] } : {}),
        });
        return { content: `Added the task "${title.trim()}" to the user's task list${typeof args['dueAt'] === 'string' ? ` (due ${args['dueAt']})` : ''}. Tell them it is added.` };
      }
      if (tool.id === 'tasks.suggest') {
        const title = typeof args['title'] === 'string' ? args['title'] : '';
        await this.#port.suggest({
          title,
          ...(typeof args['dueAt'] === 'string' ? { dueAt: args['dueAt'] } : {}),
          ...(typeof args['priority'] === 'string' ? { priority: args['priority'] } : {}),
          ...(typeof args['notes'] === 'string' ? { notes: args['notes'] } : {}),
        });
        return { content: `Added "${title.trim()}" as a suggestion. The user must accept it in Tasks before it counts.` };
      }
      return { content: `Unknown task tool ${tool.id}.`, isError: true };
    } catch (e) {
      return { content: e instanceof Error ? e.message : String(e), isError: true };
    }
  }
}

/**
 * Task tools are always usable, so offering them on every message would turn every chat into the
 * slower tool path. Offer them only when the message is about tasks or reminders.
 */
export function mentionsTasks(text: string): boolean {
  return /\b(tasks?|to-?dos?|remind(?:er|ers|me)?|deadlines?|note to self|remember to|don'?t (?:let me )?forget|to my list|on my list|due (?:date|today|tomorrow|soon|this)|overdue|checklist)\b/i.test(text);
}
