/** System check rules: the words for each row, which row to explain first, and the stagger. Pure. */
import { CHECK } from './copy.ts';
import type { CheckFailKind, CheckRow, CheckRowId } from './types.ts';

export type RowView = 'waiting' | 'running' | 'ok' | 'failed';

/** Real values only: the shell's value, in plain words. */
export function rowLabel(row: CheckRow): string {
  if (row.id !== 'os') return CHECK.labels[row.id];
  return /^macos/i.test(row.value) ? 'macOS' : 'Windows';
}

export function rowValue(row: CheckRow): string {
  const v = row.value.trim();
  switch (row.id) {
    case 'os': {
      const win = v.match(/build\s+(\d+)/i);
      const name = win ? (Number(win[1]) >= 22000 ? 'Windows 11' : 'Windows 10') : v;
      return row.state === 'failed' ? `${name} (too old)` : name;
    }
    case 'disk': return v;
    case 'dataFolder': return row.state === 'failed' ? 'Blocked' : 'Can save files';
    case 'virtualization': return v === 'on' ? 'Turned on' : v === 'off' ? 'Turned off' : 'Not detected';
    case 'port': return row.state === 'failed' ? 'In use' : /jarvis/i.test(v) ? 'Ready' : 'Free';
  }
}

/** Which failed row to explain first when several fail: the ones no retry fixes, then the rest. */
const PRIORITY: readonly CheckFailKind[] = ['osTooOld', 'virtualizationOff', 'diskLow', 'dataFolderBlocked', 'portBusy'];

export function firstFailure(rows: readonly CheckRow[]): { row: CheckRow; kind: CheckFailKind } | null {
  const failed = rows.filter((r) => r.state === 'failed' && r.failKind);
  failed.sort((a, b) => PRIORITY.indexOf(a.failKind!) - PRIORITY.indexOf(b.failKind!));
  const row = failed[0];
  return row?.failKind ? { row, kind: row.failKind } : null;
}

export const ROW_ORDER: readonly CheckRowId[] = ['os', 'disk', 'dataFolder', 'virtualization', 'port'];

/** Row states while results are revealed: `shown` rows are resolved, the next one is `running`, the rest wait. With no result yet the first row runs. */
export function rowViews(rows: readonly CheckRow[] | null, shown: number): RowView[] {
  const n = rows ? rows.length : ROW_ORDER.length;
  return Array.from({ length: n }, (_, i) => {
    if (rows && i < shown) return rows[i]!.state === 'ok' ? 'ok' : 'failed';
    return i === (rows ? shown : 0) ? 'running' : 'waiting';
  });
}

/** Results that arrive together are revealed 120 ms apart, one that arrives alone at once. */
export const STAGGER_MS = 120;
export function revealDelay(index: number, arrivedTogether: number): number {
  return arrivedTogether > 1 ? index * STAGGER_MS : 0;
}
