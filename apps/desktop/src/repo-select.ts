/** The repository dropdown's decisions, as pure functions: what rows it lists, what the closed field says, how arrow keys move, where the list opens. */
import type { DevRepoEntry } from './api.ts';

export interface RepoRow {
  kind: 'none' | 'repo' | 'add';
  /** The repository id; '' for "none"; the sentinel for the add row. */
  id: string;
  name: string;
  /** The second line: the folder, or owner/repo for a GitHub repository. */
  sub?: string;
  title?: string;
}

export const ADD_ID = '__add_repository__';

const lastFolder = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;
const where = (r: DevRepoEntry, long: boolean): string => (r.github ? `${r.github.owner}/${r.github.repo}` : long ? r.path : lastFolder(r.path));
/** The short form for the closed field: the branch work starts from, then owner/repo or the folder's own name. */
export const subShort = (r: DevRepoEntry): string => (r.sourceBranch ? `${r.sourceBranch} · ${where(r, false)}` : where(r, false));
/** The long form for a row: the branch, then owner/repo or the whole folder path. */
export const subLong = (r: DevRepoEntry): string => (r.sourceBranch ? `${r.sourceBranch} · ${where(r, true)}` : where(r, true));

/** None (only where "not code work" is a real choice), then the repositories, then the one way to add another. */
export function buildRows(repos: readonly DevRepoEntry[], allowNone: boolean, noneLabel = 'None (not code work)'): RepoRow[] {
  return [
    ...(allowNone ? [{ kind: 'none' as const, id: '', name: noneLabel }] : []),
    ...repos.map((r) => ({ kind: 'repo' as const, id: r.id, name: r.name, sub: subLong(r), title: r.path })),
    { kind: 'add' as const, id: ADD_ID, name: 'Add repository' },
  ];
}

export type TriggerState =
  | { kind: 'add' }
  | { kind: 'none'; name: string }
  | { kind: 'choose' }
  | { kind: 'repo'; name: string; sub: string; title: string };

/** What the closed field shows. With no repository and one required, the field itself is the add action: no dead list. */
export function triggerState(repos: readonly DevRepoEntry[], value: string, allowNone: boolean, noneLabel = 'None (not code work)'): TriggerState {
  if (repos.length === 0 && !allowNone) return { kind: 'add' };
  const r = repos.find((x) => x.id === value);
  if (r) return { kind: 'repo', name: r.name, sub: subShort(r), title: r.path };
  return allowNone ? { kind: 'none', name: noneLabel } : { kind: 'choose' };
}

/** The row an arrow key moves to. It does not wrap, so the end of the list is felt. */
export function moveActive(current: number, key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End', count: number): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (current < 0) return key === 'ArrowDown' ? 0 : count - 1;
  return Math.min(count - 1, Math.max(0, current + (key === 'ArrowDown' ? 1 : -1)));
}

/** Where the list opens: below the field, or above it when there is not room below and there is more above. Never wider than the window. */
export function placePopover(
  rect: { top: number; bottom: number; left: number; width: number },
  viewport: { w: number; h: number },
  listHeight: number,
  opts: { max?: number; margin?: number; minWidth?: number } = {},
): { left: number; width: number; top?: number; bottom?: number; maxHeight: number; flip: boolean } {
  const max = opts.max ?? 320;
  const margin = opts.margin ?? 8;
  const want = Math.min(listHeight, max);
  const below = viewport.h - rect.bottom - margin;
  const above = rect.top - margin;
  const flip = below < want && above > below;
  const room = Math.max(120, flip ? above : below);
  const width = Math.min(Math.max(rect.width, opts.minWidth ?? 280), viewport.w - 2 * margin);
  const left = Math.min(Math.max(margin, rect.left), viewport.w - margin - width);
  const maxHeight = Math.min(max, room);
  return flip ? { left, width, bottom: viewport.h - rect.top + 4, maxHeight, flip } : { left, width, top: rect.bottom + 4, maxHeight, flip };
}

/** The scrollTop that shows a row fully inside its list's own box, changing nothing when it is already visible. Never scrolls anything else. */
export function scrollTopFor(box: { scrollTop: number; clientHeight: number }, row: { offsetTop: number; offsetHeight: number }): number {
  if (row.offsetTop < box.scrollTop) return row.offsetTop;
  if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) return row.offsetTop + row.offsetHeight - box.clientHeight;
  return box.scrollTop;
}
