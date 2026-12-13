/**
 * Calendar watcher: every few minutes, looks at the next two weeks of each connected Google Calendar and tells the owner when something
 * changed (a new event, one moved or renamed, a new place or guest list, one cancelled). What it saw last time is kept in a small file in
 * the data folder. The first look only sets the baseline, so connecting a calendar never floods the owner.
 * It reads through the tool gateway like every other calendar read, so the workspace rules apply and each read is audited.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { changeKey, describeChange, diffCalendar, snapshotOf, type CalendarSnapshot, type NewNotice, type WatchedEvent } from '@jarvis/notifications';
import { eligibleAccounts, type CalendarEventData, type IntegrationAccount, type WorkspaceInfo } from '@jarvis/tool-gateway';

/** How far ahead it looks, and how many events one read can return before the list may have been cut off. */
export const LOOK_AHEAD_DAYS = 14;
export const READ_LIMIT = 80;
/** More changes than this at once become one summary notice, so a bulk edit does not bury the owner. */
export const MAX_INDIVIDUAL = 5;

interface WatchFile { enabled: boolean; accounts: Record<string, CalendarSnapshot>; lastRun?: { at: string; accounts: number; changes: number; problems: string[] } }
const DEFAULTS = (): WatchFile => ({ enabled: true, accounts: {} });

export class CalendarWatchState {
  readonly #file: string;
  constructor(dataDir: string) {
    this.#file = join(dataDir, 'calendar-watch.json');
  }

  async read(): Promise<WatchFile> {
    try {
      const j = JSON.parse(await readFile(this.#file, 'utf8')) as Partial<WatchFile>;
      return { ...DEFAULTS(), ...j, accounts: j.accounts ?? {} };
    } catch {
      return DEFAULTS();
    }
  }

  async #write(w: WatchFile): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true });
    await writeFile(this.#file, JSON.stringify(w));
  }

  async setEnabled(enabled: boolean): Promise<void> {
    const cur = await this.read();
    // Turning it back on starts from a fresh look, so what changed while it was off is not announced.
    await this.#write({ ...cur, enabled, ...(enabled ? { accounts: {} } : {}) });
  }

  async save(accounts: Record<string, CalendarSnapshot>, lastRun: NonNullable<WatchFile['lastRun']>): Promise<void> {
    const cur = await this.read();
    await this.#write({ ...cur, accounts: { ...cur.accounts, ...accounts }, lastRun });
  }
}

export interface WatchDeps {
  state: CalendarWatchState;
  owner: () => Promise<{ id: string } | undefined>;
  workspaces: (userId: string) => Promise<WorkspaceInfo[]>;
  accounts: (userId: string) => Promise<IntegrationAccount[]>;
  /** One read of the calendar through the gateway: the events, or why it failed. */
  read: (workspace: WorkspaceInfo, accountId: string, from: Date, to: Date) => Promise<{ ok: true; events: CalendarEventData[] } | { ok: false; error: string }>;
  notify: (userId: string, n: NewNotice) => Promise<unknown>;
  timeZone: (userId: string) => Promise<string>;
  now?: () => Date;
}

const watched = (e: CalendarEventData): WatchedEvent => ({ id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, attendees: e.attendees });

/** One pass. Returns how many calendars it looked at and how many changes it found. */
export async function watchCalendars(d: WatchDeps): Promise<{ checked: number; changes: number; skipped?: 'off' | 'no owner' }> {
  const state = await d.state.read();
  if (!state.enabled) return { checked: 0, changes: 0, skipped: 'off' };
  const owner = await d.owner();
  if (!owner) return { checked: 0, changes: 0, skipped: 'no owner' };
  const now = (d.now ?? (() => new Date()))();
  const to = new Date(now.getTime() + LOOK_AHEAD_DAYS * 86_400_000);
  const tz = await d.timeZone(owner.id);

  // Each connected calendar once, read through the first workspace that may use it.
  const all = await d.accounts(owner.id);
  // A calendar that only one workspace may use belongs to that workspace, and its change notices show only there; one shared by several shows in all.
  const targets = new Map<string, { account: IntegrationAccount; workspace: WorkspaceInfo; users: string[] }>();
  for (const ws of await d.workspaces(owner.id)) {
    if (ws.localOnly) continue;
    for (const a of eligibleAccounts(all, 'google-calendar', ws)) {
      const t = targets.get(a.id);
      if (t) t.users.push(ws.id); else targets.set(a.id, { account: a, workspace: ws, users: [ws.id] });
    }
  }
  const scopeOf = (accountId: string): { workspaceId?: string } => { const u = targets.get(accountId)?.users; return u?.length === 1 ? { workspaceId: u[0]! } : {}; };

  const saved: Record<string, CalendarSnapshot> = {};
  const found: { accountId: string; label: string; change: ReturnType<typeof diffCalendar>[number] }[] = [];
  const problems: string[] = [];
  for (const [id, t] of targets) {
    const r = await d.read(t.workspace, id, now, to);
    if (!r.ok) { problems.push(`${t.account.label}: ${r.error}`); continue; }   // keep the old snapshot: a failed read must not look like "everything was cancelled"
    const next = snapshotOf(now, to, r.events.map(watched), r.events.length >= READ_LIMIT - 10);
    for (const change of diffCalendar(state.accounts[id], next, now)) found.push({ accountId: id, label: t.account.label, change });
    saved[id] = next;
  }

  if (found.length > MAX_INDIVIDUAL) {
    // Tied to a workspace only when every change came from calendars of that one workspace.
    const owners = new Set(found.map((f) => scopeOf(f.accountId).workspaceId ?? ''));
    const only = owners.size === 1 ? [...owners][0]! : '';
    await d.notify(owner.id, { kind: 'calendar_change', title: `${found.length} changes in your calendar`, body: 'Several events were added, moved or cancelled. Open Today to see your day.', screen: 'today', ...(only ? { workspaceId: only } : {}), dedupeKey: `cal-bulk:${now.toISOString().slice(0, 16)}` });
  } else {
    for (const f of found) {
      const text = describeChange(f.change, targets.size > 1 ? f.label : '', tz);
      await d.notify(owner.id, { kind: 'calendar_change', title: text.title, body: text.body, screen: 'today', ...scopeOf(f.accountId), dedupeKey: changeKey(f.accountId, f.change) });
    }
  }
  await d.state.save(saved, { at: now.toISOString(), accounts: targets.size, changes: found.length, problems });
  return { checked: targets.size, changes: found.length };
}
