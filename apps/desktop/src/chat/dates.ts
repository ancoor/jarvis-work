/** Dates and counts as the chat shows them: 24 h clock, day names spelled here so the text never depends on the machine's locale. */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Today, 14:05", "Yesterday, 14:05", "Tue 9 Dec, 14:05" this year, "9 Dec 2025, 14:05" before that. Empty for an unreadable date. */
export function formatWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (sameDay(d, now)) return `Today, ${clock(d)}`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, yesterday)) return `Yesterday, ${clock(d)}`;
  if (d.getFullYear() === now.getFullYear()) return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${clock(d)}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${clock(d)}`;
}

/** The end-of-history line always carries the year: "Tue 9 Dec 2026, 14:05". */
export function formatStarted(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${clock(d)}`;
}

const grouped = (n: number) => Math.trunc(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** "1 message", "142 messages", "1,420 messages". */
export const messagesLine = (messages: number): string => `${grouped(messages)} ${messages === 1 ? 'message' : 'messages'}`;

/** "1 part, 12 messages", "3 parts, 1,420 messages" (kept for callers that want the parts). */
export function countLine(parts: number, messages: number): string {
  return `${grouped(parts)} ${parts === 1 ? 'part' : 'parts'}, ${grouped(messages)} ${messages === 1 ? 'message' : 'messages'}`;
}
