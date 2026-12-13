/**
 * Settings and progress for the Slack task scanner, in a small file in the data folder. The scanner is OFF until
 * the owner turns it on: it reads their work messages on a schedule, which is their decision to make.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ScanFilters, ScanResult, ScanState, SeenEntry } from '@jarvis/inbox';

export interface ScanSettings {
  enabled: boolean;
  /** Which sources are read. Gmail is off until the owner turns it on: it is a separate consent. */
  sources: { slack: boolean; gmail: boolean };
  /** Minutes between scans while JARVIS is open. */
  everyMinutes: number;
  accounts: Record<string, ScanState>;
  filters: ScanFilters;
  lastRun?: { at: string; messages: number; drafts: number; fresh: boolean; problems: string[]; seen: SeenEntry[] };
}

export const MIN_EVERY = 5;
export const MAX_EVERY = 240;
const DEFAULTS: ScanSettings = { enabled: false, sources: { slack: true, gmail: false }, everyMinutes: 15, accounts: {}, filters: { skipChannels: [], vipSenders: [], quietDays: [] } };

export class SlackScanSettings {
  readonly #file: string;
  constructor(dataDir: string) {
    this.#file = join(dataDir, 'slack-scan.json');
  }

  async read(): Promise<ScanSettings> {
    try {
      const j = JSON.parse(await readFile(this.#file, 'utf8')) as Partial<ScanSettings>;
      return { ...DEFAULTS, ...j, sources: { ...DEFAULTS.sources, ...(j.sources ?? {}) }, accounts: j.accounts ?? {}, filters: { ...DEFAULTS.filters, ...(j.filters ?? {}) } };
    } catch {
      return { ...DEFAULTS, sources: { ...DEFAULTS.sources }, accounts: {}, filters: { skipChannels: [], vipSenders: [], quietDays: [] } };
    }
  }

  async #write(s: ScanSettings): Promise<ScanSettings> {
    await mkdir(dirname(this.#file), { recursive: true });
    await writeFile(this.#file, JSON.stringify(s, null, 2));
    return s;
  }

  async configure(patch: { enabled?: boolean; everyMinutes?: number; sources?: { slack?: boolean; gmail?: boolean }; filters?: Partial<ScanFilters> }): Promise<ScanSettings> {
    const cur = await this.read();
    const filters = patch.filters ? mergeFilters(cur.filters, patch.filters) : cur.filters;
    if (patch.everyMinutes !== undefined && (!Number.isFinite(patch.everyMinutes) || patch.everyMinutes < MIN_EVERY || patch.everyMinutes > MAX_EVERY)) throw new Error(`Choose between ${MIN_EVERY} and ${MAX_EVERY} minutes.`);
    return this.#write({ ...cur, filters, ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.sources ? { sources: { ...cur.sources, ...(typeof patch.sources.slack === 'boolean' ? { slack: patch.sources.slack } : {}), ...(typeof patch.sources.gmail === 'boolean' ? { gmail: patch.sources.gmail } : {}) } } : {}), ...(patch.everyMinutes !== undefined ? { everyMinutes: Math.round(patch.everyMinutes) } : {}) });
  }

  async state(accountId: string): Promise<ScanState | undefined> {
    return (await this.read()).accounts[accountId];
  }

  async saveState(accountId: string, st: ScanState): Promise<void> {
    const cur = await this.read();
    await this.#write({ ...cur, accounts: { ...cur.accounts, [accountId]: st } });
  }

  async recordRun(r: ScanResult): Promise<void> {
    const cur = await this.read();
    await this.#write({ ...cur, lastRun: { at: new Date().toISOString(), messages: r.messages, drafts: r.drafts, fresh: r.fresh, problems: r.problems.slice(0, 5), seen: r.seen } });
  }

  /** Forget where each account was up to, so the next scan is a fresh one (it looks back four days). Drafts already made are kept and never duplicated. */
  async reset(): Promise<void> {
    const cur = await this.read();
    const { lastRun: _gone, ...rest } = cur;
    await this.#write({ ...rest, accounts: {} });
  }

  /** Whether a scheduled scan is due now. */
  async due(now: Date): Promise<boolean> {
    const s = await this.read();
    if (!s.enabled) return false;
    return !s.lastRun || now.getTime() - Date.parse(s.lastRun.at) >= s.everyMinutes * 60_000;
  }
}

const cleanList = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(what + ' must be a list of text.');
  const out = [...new Set((v as string[]).map((x) => x.trim()).filter(Boolean))];
  if (out.length > 50 || out.some((x) => x.length > 80)) throw new Error(what + ': at most 50 entries of up to 80 characters.');
  return out;
};

/** Validates the owner's skip list, VIP list and quiet days; a field left out keeps its current value. */
export function mergeFilters(cur: ScanFilters, patch: Partial<ScanFilters>): ScanFilters {
  const days = patch.quietDays;
  if (days !== undefined && (!Array.isArray(days) || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) throw new Error('Quiet days must be days of the week.');
  return {
    skipChannels: patch.skipChannels !== undefined ? cleanList(patch.skipChannels, 'Channels to skip') : cur.skipChannels,
    vipSenders: patch.vipSenders !== undefined ? cleanList(patch.vipSenders, 'VIP people') : cur.vipSenders,
    quietDays: days !== undefined ? [...new Set(days)].sort((a, b) => a - b) : cur.quietDays,
  };
}
