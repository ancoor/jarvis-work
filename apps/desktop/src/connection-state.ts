/** What a connection card says about its accounts: pure decisions, so the screen only draws them. */

export type Tone = 'neutral' | 'success' | 'warning' | 'info' | 'danger';

export interface AccountLike { status?: string | undefined; enabled: boolean }

export interface Rollup { tone: Tone; label: string; icon: 'check' | 'alert' | 'clock' | 'slash' | 'plus' }

/**
 * The one chip at the top of a connection card: whether to look closer without reading the rows.
 * Order of importance: waiting, needs sign-in, paused, connected. A failed attempt is shown on its own row, not here.
 */
export function rollup(accounts: readonly AccountLike[], waiting: boolean, appName = 'GitHub'): Rollup {
  if (accounts.length === 0) return { tone: 'neutral', label: 'Not connected', icon: 'plus' };
  if (waiting) return { tone: 'info', label: `Waiting for ${appName}`, icon: 'clock' };
  const needs = accounts.filter((a) => a.status !== 'connected').length;
  if (needs > 0) return { tone: 'warning', label: needs === 1 ? 'Needs sign-in' : `${needs} need sign-in`, icon: 'alert' };
  if (accounts.every((a) => !a.enabled)) return { tone: 'neutral', label: 'Paused', icon: 'slash' };
  return { tone: 'success', label: 'Connected', icon: 'check' };
}

export type RowState = 'signed-in' | 'paused' | 'needs-sign-in' | 'needs-attention' | 'waiting' | 'failed';

/** The state one account row shows. A sign-in in progress or a failed attempt for this account wins over what is stored. */
export function rowState(a: AccountLike, o: { waiting: boolean; failed: boolean }): RowState {
  if (o.waiting) return 'waiting';
  if (o.failed) return 'failed';
  if (a.status === 'connected') return a.enabled ? 'signed-in' : 'paused';
  return a.status === 'error' ? 'needs-attention' : 'needs-sign-in';
}

export const STATE_TEXT: Record<RowState, string> = {
  'signed-in': 'Signed in', paused: 'Paused', 'needs-sign-in': 'Needs sign-in', 'needs-attention': 'Needs sign-in', waiting: 'Signing in', failed: 'Sign-in failed',
};

/** Two letters for the avatar, from a handle or a label: "ancoor-dev" is AD, "Home GitHub" is HG, "x" is X. */
export function initials(text: string): string {
  const words = text.replace(/^@/, '').split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0]!;
  return (words.length > 1 ? first[0]! + words[1]![0]! : first.slice(0, 2)).toUpperCase();
}

/** "2:41" from milliseconds left, never negative. */
export function countdown(msLeft: number): string {
  const s = Math.max(0, Math.ceil(msLeft / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The repository chips: up to three names, then "+N more". */
export function repoChips(names: readonly string[], max = 3): { shown: string[]; more: number } {
  return { shown: names.slice(0, max), more: Math.max(0, names.length - max) };
}

/** Where an account applies, in plain words. */
export function scopeText(a: { kind: string; workspaceIds?: readonly string[] | undefined }, nameOf: (id: string) => string): string {
  return a.workspaceIds && a.workspaceIds.length > 0 ? `Only in ${a.workspaceIds.map(nameOf).join(', ')}` : a.kind === 'work' ? 'Company workspaces' : 'Personal and other workspaces';
}
