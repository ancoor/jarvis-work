/**
 * Full export in open formats (spec Module 21, data portability): JSON for every table that holds
 * the owner's data, Markdown for conversations and notes, and the original files. Nothing here needs
 * JARVIS to read it again. Credentials, tokens and API keys are never exported; the export is plain
 * (not encrypted), so it is meant for the owner to keep on their own storage.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Tables exported as JSON. Secret-bearing tables are deliberately absent. Feature plug-ins add their own (ExportOptions.tables). */
export const EXPORT_TABLES = [
  'workspaces', 'projects', 'conversations', 'conversation_messages', 'memories', 'tasks',
  'research_reports', 'dev_tasks', 'files', 'integration_accounts', 'ai_settings',
] as const;

/** A folder of Markdown (or other) files a feature plug-in writes from the exported tables. */
export interface ExportExtra {
  /** The folder under the export, e.g. 'notes'. */
  folder: string;
  /** One line for README.txt describing the folder. */
  readme: string;
  /** Writes the files into `dir` from the exported rows (every table, by name) and returns how many were written. */
  write(data: Readonly<Record<string, readonly Record<string, unknown>[]>>, dir: string): Promise<number>;
}

export interface ExportOptions {
  /** Tables to export besides EXPORT_TABLES. */
  tables?: readonly string[];
  extras?: readonly ExportExtra[];
}

export interface ExportSource {
  /** Every row of a table that belongs to the owner, as plain objects. */
  rows(table: string): Promise<Record<string, unknown>[]>;
  /** The original bytes of a stored file, or undefined if the blob is missing. */
  blob(hash: string): Promise<Uint8Array | undefined>;
}

export interface ExportResult {
  folder: string;
  tables: Record<string, number>;
  conversations: number;
  notes: number;
  files: number;
  missingFiles: string[];
}

const safe = (s: string, max = 60): string => (s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || 'untitled');

function text(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  return (content as { type?: string; text?: string }[]).map((p) => (p.type === 'text' ? (p.text ?? '') : `[${p.type ?? 'attachment'}]`)).join('\n');
}

export function conversationMarkdown(c: Record<string, unknown>, messages: Record<string, unknown>[]): string {
  const title = typeof c['title'] === 'string' && c['title'] ? c['title'] : 'Untitled conversation';
  const lines = [`# ${title}`, '', `Started ${String(c['created_at'] ?? '')}`, ''];
  for (const m of messages) {
    const who = m['role'] === 'user' ? 'You' : m['role'] === 'assistant' ? 'JARVIS' : String(m['role']);
    lines.push(`**${who}:**`, '', text(m['content']), '');
  }
  return lines.join('\n');
}

export async function exportAll(source: ExportSource, destination: string, now: Date = new Date(), options: ExportOptions = {}): Promise<ExportResult> {
  const folder = join(destination, `jarvis-export-${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`);
  await mkdir(join(folder, 'data'), { recursive: true });
  await mkdir(join(folder, 'conversations'), { recursive: true });
  for (const x of options.extras ?? []) await mkdir(join(folder, x.folder), { recursive: true });
  await mkdir(join(folder, 'files'), { recursive: true });

  const tables: Record<string, number> = {};
  const data: Record<string, Record<string, unknown>[]> = {};
  for (const t of [...EXPORT_TABLES, ...(options.tables ?? [])]) {
    data[t] = await source.rows(t);
    tables[t] = data[t]!.length;
    await writeFile(join(folder, 'data', `${t}.json`), JSON.stringify(data[t], null, 2));
  }

  const byConversation = new Map<string, Record<string, unknown>[]>();
  for (const m of data['conversation_messages']!) {
    const id = String(m['conversation_id']);
    (byConversation.get(id) ?? byConversation.set(id, []).get(id)!).push(m);
  }
  let conversations = 0;
  for (const c of data['conversations']!) {
    const msgs = (byConversation.get(String(c['id'])) ?? []).sort((a, b) => String(a['created_at']).localeCompare(String(b['created_at'])));
    const day = String(c['created_at'] ?? '').slice(0, 10);
    await writeFile(join(folder, 'conversations', `${day} ${safe(String(c['title'] ?? ''))} (${String(c['id']).slice(0, 8)}).md`), conversationMarkdown(c, msgs));
    conversations++;
  }

  let notes = 0;
  for (const x of options.extras ?? []) notes += await x.write(data, join(folder, x.folder));

  let files = 0;
  const missingFiles: string[] = [];
  const used = new Set<string>();
  for (const f of data['files']!) {
    const bytes = await source.blob(String(f['blob_hash']));
    const name = String(f['filename'] ?? 'file');
    if (!bytes) { missingFiles.push(name); continue; }
    let out = safe(name, 120);
    for (let i = 2; used.has(out.toLowerCase()); i++) out = `${i}-${safe(name, 120)}`;
    used.add(out.toLowerCase());
    await writeFile(join(folder, 'files', out), bytes);
    files++;
  }

  await writeFile(join(folder, 'README.txt'), [
    'JARVIS export', `Made ${now.toISOString()}`, '',
    'data/           every table of your data as JSON (credentials and API keys are never included)',
    'conversations/  each conversation as a Markdown file',
    ...(options.extras ?? []).map((x) => x.readme),
    'files/          the original files you uploaded',
    '', 'This export is not encrypted. Keep it on storage you trust.', '',
  ].join('\n'));
  return { folder, tables, conversations, notes, files, missingFiles };
}
