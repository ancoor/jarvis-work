/**
 * Progress box logic (the shared "background task" box). Pure, so the numbers, the words and the screen-reader announcements are tested apart from
 * the component. Three kinds of value, never mixed up: a real percent, a guessed percent ("About 40%") and no percent at all (an elapsed counter).
 */

export type ProgressValue =
  | { kind: 'percent'; percent: number }
  | { kind: 'estimate'; percent: number }
  | { kind: 'unknown'; elapsedS: number };

export type ProgressStatus = 'running' | 'done' | 'error' | 'cancelled';

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const safe = (n: number) => (Number.isFinite(n) ? n : 0);

/** 0 to 100, whole numbers. */
export function clampPercent(n: number): number {
  return clamp(Math.round(safe(n)), 0, 100);
}

/** A byte count in the unit a person reads: "46 MB", "1.3 GB". Under 1 MB it says "under 1 MB". */
export function formatBytes(bytes: number): string {
  const b = Math.max(0, safe(bytes));
  const mb = b / 1_000_000;
  if (mb < 1) return b === 0 ? '0 MB' : 'under 1 MB';
  if (mb < 1000) return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
  const gb = mb / 1000;
  return `${Math.round(gb * 10) / 10} GB`;
}

/** "92 of 219 MB" (one unit when both sides share it). */
export function formatDone(doneBytes: number, totalBytes: number): string {
  const d = formatBytes(doneBytes);
  const t = formatBytes(totalBytes);
  const du = d.split(' ')[1];
  const tu = t.split(' ')[1];
  if (du && tu && du === tu && d !== 'under 1 MB') return `${d.split(' ')[0]} of ${t}`;
  return `${d} of ${t}`;
}

/** Time left in words: "a few seconds left", "about 40 seconds left", "about 3 minutes left". Null when there is no honest figure. */
export function formatEta(etaS: number | null | undefined): string | null {
  if (etaS == null || !Number.isFinite(etaS) || etaS < 0) return null;
  if (etaS < 10) return 'a few seconds left';
  if (etaS < 55) return `about ${Math.max(10, Math.round(etaS / 5) * 5)} seconds left`;
  const min = Math.max(1, Math.round(etaS / 60));
  if (min < 60) return `about ${min} ${min === 1 ? 'minute' : 'minutes'} left`;
  const h = Math.round(etaS / 360) / 10;
  return `about ${h} hours left`;
}

/** The elapsed counter in words: "12 seconds", "1 minute 5 seconds". */
export function formatElapsed(elapsedS: number): string {
  const s = Math.max(0, Math.floor(safe(elapsedS)));
  const secs = (n: number) => `${n} ${n === 1 ? 'second' : 'seconds'}`;
  if (s < 60) return secs(s);
  const m = Math.floor(s / 60);
  const r = s % 60;
  const mins = `${m} ${m === 1 ? 'minute' : 'minutes'}`;
  return r === 0 ? mins : `${mins} ${secs(r)}`;
}

/** An estimate is shown rounded to the nearest 5 so it does not pretend to be exact. */
export function estimateStep(percent: number): number {
  return clamp(Math.round(clampPercent(percent) / 5) * 5, 0, 100);
}

/** The big figure on the right of the box. */
export function figureText(value: ProgressValue, status: ProgressStatus = 'running'): string {
  if (status === 'done') return '100%';
  switch (value.kind) {
    case 'percent': return `${clampPercent(value.percent)}%`;
    case 'estimate': return `About ${estimateStep(value.percent)}%`;
    case 'unknown': return `${formatElapsed(value.elapsedS)} elapsed`;
  }
}

/** How full the bar is (0 to 100). An unknown value has no fill: the component draws a moving or striped segment instead. */
export function fillPercent(value: ProgressValue, status: ProgressStatus = 'running'): number {
  if (status === 'done') return 100;
  if (value.kind === 'unknown') return 0;
  return value.kind === 'estimate' ? estimateStep(value.percent) : clampPercent(value.percent);
}

/** aria-valuenow: absent for an unknown value (the correct indeterminate form), a whole number otherwise. */
export function ariaNow(value: ProgressValue, status: ProgressStatus = 'running'): number | undefined {
  if (status === 'done') return 100;
  if (value.kind === 'unknown') return undefined;
  return value.kind === 'estimate' ? estimateStep(value.percent) : clampPercent(value.percent);
}

/** "92 of 219 MB" read aloud: units spelled out. */
function spoken(detail: string): string {
  return detail.replace(/\bMB\b/g, 'megabytes').replace(/\bGB\b/g, 'gigabytes');
}

/** aria-valuetext, for example "Downloading the voice, 42 percent, 92 of 219 megabytes, about 40 seconds left". */
export function valueText(p: { label: string; value: ProgressValue; status?: ProgressStatus; detail?: string | undefined; etaS?: number | null | undefined }): string {
  const status = p.status ?? 'running';
  const parts = [p.label];
  if (status === 'done') parts.push('done');
  else if (p.value.kind === 'percent') parts.push(`${clampPercent(p.value.percent)} percent`);
  else if (p.value.kind === 'estimate') parts.push(`about ${estimateStep(p.value.percent)} percent`);
  else parts.push(`working, ${formatElapsed(p.value.elapsedS)} so far`);
  if (p.detail) parts.push(spoken(p.detail));
  const eta = formatEta(p.etaS);
  if (eta && status === 'running') parts.push(eta);
  return parts.join(', ');
}

/** What the box shows for the time-left slot: only a real estimate, never a placeholder. */
export function timeLeftText(status: ProgressStatus, etaS: number | null | undefined): string | null {
  return status === 'running' ? formatEta(etaS) : null;
}

/** The last quarter mark passed: 0, 25, 50, 75 or 100. */
export function milestoneOf(value: ProgressValue): number {
  if (value.kind === 'unknown') return 0;
  const p = value.kind === 'estimate' ? estimateStep(value.percent) : clampPercent(value.percent);
  return p >= 100 ? 100 : Math.floor(p / 25) * 25;
}

export interface ProgressSnapshot { status: ProgressStatus; value: ProgressValue }

/**
 * What a screen reader is told, or null for nothing. Only a change of state and the 25, 50, 75 and 100 percent marks are announced, never every tick.
 * `prev` is null for the first snapshot (nothing is announced for a box that appears already running, its label is read as the bar is reached).
 */
export function announcement(prev: ProgressSnapshot | null, next: ProgressSnapshot, label: string, texts: { doneText?: string | undefined; error?: string | undefined } = {}): string | null {
  if (!prev) return null;
  if (prev.status !== next.status) {
    switch (next.status) {
      case 'done': return texts.doneText ? `${label}: ${texts.doneText}` : `${label}: done`;
      case 'error': return `${label}: ${texts.error ?? 'stopped with a problem'}`;
      case 'cancelled': return `${label}: cancelled`;
      case 'running': return `${label}: started`;
    }
  }
  if (next.status !== 'running') return null;
  const a = milestoneOf(prev.value);
  const b = milestoneOf(next.value);
  if (b > a && b > 0) return `${label}: ${b} percent`;
  return null;
}
