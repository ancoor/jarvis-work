/**
 * Reads a deadline out of a task typed in plain words ("call the bank tomorrow at 10", "pay rent on friday", "stretch in 2 hours").
 * It only understands a few common phrases, and the owner sees what it understood and can undo it. Pure, so it is tested.
 */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_RE = DAYS.map((d) => d.slice(0, 3)).join('|');

export interface Guess { at: Date; label: string; rest: string }

const pad = (n: number): string => String(n).padStart(2, '0');

function label(at: Date, now: Date): string {
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const sameDay = at.toDateString() === now.toDateString();
  const tomorrow = at.toDateString() === new Date(now.getTime() + 86_400_000).toDateString();
  if (sameDay) return `today at ${time}`;
  if (tomorrow) return `tomorrow at ${time}`;
  return `${at.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} at ${time}`;
}

/** "10" with no am/pm: 1 to 6 reads as the afternoon, 7 to 11 as the morning, 12 as noon. */
function hour24(h: number, suffix: string | undefined): number {
  if (suffix === 'pm') return h === 12 ? 12 : h + 12;
  if (suffix === 'am') return h === 12 ? 0 : h;
  if (h >= 1 && h <= 6) return h + 12;
  return h;
}

export function whenFromWords(text: string, now: Date): Guess | undefined {
  let rest = ` ${text} `;
  const take = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(rest);
    if (m) rest = rest.replace(re, ' ');
    return m;
  };

  // "in 2 hours", "in 30 minutes", "in 3 days"
  const rel = take(/\s(?:in)\s+(\d{1,3})\s*(minutes?|mins?|hours?|hrs?|days?)\b/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const ms = unit.startsWith('m') ? n * 60_000 : unit.startsWith('h') ? n * 3_600_000 : n * 86_400_000;
    const at = new Date(now.getTime() + ms);
    if (unit.startsWith('d')) at.setHours(9, 0, 0, 0);
    return { at, label: label(at, now), rest: tidy(rest) };
  }

  let day: Date | undefined;
  const word = take(/\s(?:on\s+)?(today|tonight|tomorrow|tmrw)\b/i);
  if (word) {
    const w = word[1]!.toLowerCase();
    day = new Date(now);
    if (w === 'tomorrow' || w === 'tmrw') day.setDate(day.getDate() + 1);
  } else {
    const wd = take(new RegExp(`\\s(?:on\\s+|next\\s+|this\\s+)?(${DAY_RE})[a-z]*\\b`, 'i'));
    if (wd) {
      const target = DAYS.findIndex((d) => d.startsWith(wd[1]!.toLowerCase()));
      day = new Date(now);
      let add = (target - day.getDay() + 7) % 7;
      if (add === 0) add = 7;
      day.setDate(day.getDate() + add);
    }
  }

  let hh: number | undefined;
  let mm = 0;
  const t = take(/\s(?:at|by|@)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i) ?? take(/\s(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (t) {
    const h = Number(t[1]);
    if (h <= 23) { hh = hour24(h, t[3]?.toLowerCase()); mm = t[2] ? Number(t[2]) : 0; }
  }
  if (!day && hh === undefined) return undefined;

  const at = new Date(day ?? now);
  at.setHours(hh ?? 9, mm, 0, 0);
  if (!day && at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1); // "at 10" said at 11 means tomorrow
  if (word && /tonight/i.test(word[1]!) && hh === undefined) at.setHours(20, 0, 0, 0);
  const cleaned = tidy(rest);
  if (!cleaned) return undefined;
  return { at, label: label(at, now), rest: cleaned };
}

function tidy(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '').replace(/\s+(?:on|by|at|before|for)$/i, '').trim();
}
