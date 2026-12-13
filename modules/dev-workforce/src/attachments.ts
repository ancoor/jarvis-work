/**
 * Screenshots the owner attached to a task. They are copied into the task's own worktree under `.jarvis/attachments/` (kept out of git,
 * so they are never committed) and the agent is told to open them with its Read tool, which shows it the picture.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface AttachmentFile {
  name: string;
  mime: string;
  data: Uint8Array;
}

export interface SavedAttachment {
  name: string;
  /** Relative to the worktree, with forward slashes. */
  path: string;
  bytes: number;
}

export const ATTACH_DIR = '.jarvis/attachments';
const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };

export const safeFileName = (name: string, mime: string): string => {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'screenshot';
  return base + (EXT[mime] ?? '.png');
};

/** Writes the files into the worktree. `first` numbers them after any already saved, so a later batch never overwrites an earlier one. */
export async function saveAttachments(worktree: string, files: readonly AttachmentFile[], first = 1): Promise<SavedAttachment[]> {
  const out: SavedAttachment[] = [];
  let n = first;
  for (const f of files) {
    if (!EXT[f.mime]) continue;
    const rel = `${ATTACH_DIR}/${n++}-${safeFileName(f.name, f.mime)}`;
    const abs = resolve(worktree, rel);
    if (!abs.startsWith(resolve(worktree))) continue;
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, f.data);
    out.push({ name: f.name.slice(0, 120), path: rel, bytes: f.data.byteLength });
  }
  return out;
}

/** Keeps `.jarvis/` out of every commit made in this repository's worktrees, without touching the project's own .gitignore. */
export async function excludeLocally(excludeFile: string, pattern = '.jarvis/'): Promise<void> {
  let cur = '';
  try { cur = await readFile(excludeFile, 'utf8'); } catch { /* none yet */ }
  if (cur.split(/\r?\n/).includes(pattern)) return;
  await mkdir(dirname(excludeFile), { recursive: true });
  await writeFile(excludeFile, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${pattern}\n`);
}

export const attachmentSection = (paths: readonly string[]): string =>
  paths.length === 0 ? '' : [
    '<screenshots>',
    'The owner attached these images. They are part of the requirements. Open each one with the Read tool before you start (Read shows you the picture). If a screenshot and the written text disagree, ask the owner which is right.',
    ...paths.map((p) => `- ${p}`),
    'They are local reference files: do not commit them or copy them into the project.',
    '</screenshots>',
  ].join('\n');
