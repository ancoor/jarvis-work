/**
 * Retention (spec Module 21): keep the newest backup of each of the last N days, weeks and months
 * (default 7 daily, 4 weekly, 6 monthly) and let the rest go. A backup that serves several periods
 * is kept once. The newest backup is always kept. Times are UTC.
 */
export interface Retention {
  daily: number;
  weekly: number;
  monthly: number;
}

export const DEFAULT_RETENTION: Retention = { daily: 7, weekly: 4, monthly: 6 };

const day = (d: Date): string => d.toISOString().slice(0, 10);
const month = (d: Date): string => d.toISOString().slice(0, 7);
/** ISO-like week bucket: the Monday (UTC) that starts the week. */
function week(d: Date): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}

/** Which of these backups to delete. `items` need only a name and the time they were made. */
export function toDelete(items: readonly { name: string; at: Date }[], policy: Retention = DEFAULT_RETENTION): string[] {
  const newestFirst = [...items].sort((a, b) => b.at.getTime() - a.at.getTime());
  const keep = new Set<string>();
  const pick = (bucket: (d: Date) => string, n: number) => {
    const seen = new Set<string>();
    for (const it of newestFirst) {
      const b = bucket(it.at);
      if (seen.has(b)) continue;
      if (seen.size >= n) break;
      seen.add(b);
      keep.add(it.name);
    }
  };
  pick(day, policy.daily);
  pick(week, policy.weekly);
  pick(month, policy.monthly);
  if (newestFirst[0]) keep.add(newestFirst[0].name);
  return newestFirst.filter((i) => !keep.has(i.name)).map((i) => i.name);
}
