/**
 * The brief as ONE piece of text with fixed headings, and back to the seven boxes the server stores. The owner edits one field; nothing
 * about the stored format changes, and no text is lost in either direction.
 *
 * Only a line that is exactly `## ` plus one of the known headings starts a section. Any other `## something` (for example inside a quoted
 * message) stays as ordinary text of the section it is in. A quoted line that is exactly a known heading is escaped with a backslash when
 * the boxes are turned into text, and unescaped when the text is turned back into boxes, so it can never split a section.
 */
import { EMPTY_BRIEF, type BriefKey, type BriefSections } from './brief.ts';

/** The headings, in the order they are written. */
export const BRIEF_HEADINGS: { key: BriefKey; heading: string }[] = [
  { key: 'goal', heading: 'Goal' },
  { key: 'background', heading: 'Background' },
  { key: 'requirements', heading: 'Requirements' },
  { key: 'constraints', heading: 'Constraints' },
  { key: 'acceptance', heading: 'Acceptance criteria' },
  { key: 'outOfScope', heading: 'Out of scope' },
  { key: 'extra', heading: 'More details' },
];

const byHeading = new Map(BRIEF_HEADINGS.map((h) => [h.heading.toLowerCase(), h.key] as const));
const headingLine = (line: string): BriefKey | undefined => {
  const m = /^## +(.+?)\s*$/.exec(line);
  return m ? byHeading.get(m[1]!.toLowerCase()) : undefined;
};
/** A heading, or a heading with backslashes in front of it: such lines are escaped one more level so that reading them back is exact. */
const headingLike = (line: string): boolean => headingLine(line.replace(/^\\+/, '')) !== undefined;

/** The boxes as one text, empty boxes left out. */
export function briefToText(b: BriefSections): string {
  const out: string[] = [];
  for (const { key, heading } of BRIEF_HEADINGS) {
    const body = b[key].trim();
    if (!body) continue;
    const safe = body.split('\n').map((l) => (headingLike(l) ? `\\${l}` : l)).join('\n');
    out.push(`## ${heading}\n${safe}`);
  }
  return out.join('\n\n');
}

/** One text back to the boxes. Text before the first heading belongs to the goal; a heading written twice has its parts joined. */
export function textToBrief(text: string): BriefSections {
  const parts: Record<BriefKey, string[]> = { goal: [], background: [], requirements: [], constraints: [], acceptance: [], outOfScope: [], extra: [] };
  let current: BriefKey = 'goal';
  const before: string[] = [];
  let seen = false;
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const key = headingLine(raw);
    if (key) { current = key; seen = true; continue; }
    const line = raw.startsWith('\\') && headingLike(raw) ? raw.slice(1) : raw;
    (seen ? parts[current] : before).push(line);
  }
  const join = (lines: string[]): string => lines.join('\n').trim();
  const out: BriefSections = { ...EMPTY_BRIEF };
  for (const { key } of BRIEF_HEADINGS) out[key] = join(parts[key]);
  const lead = join(before);
  if (lead) out.goal = out.goal ? `${lead}\n${out.goal}` : lead;
  // Two headings of the same kind were already joined above by pushing into one list.
  return out;
}

/** The headings with no text yet, for a "Template" button and for "Add section". */
export function missingHeadings(text: string): string[] {
  const have = textToBrief(text);
  return BRIEF_HEADINGS.filter(({ key }) => !have[key].trim()).map((h) => h.heading);
}

/** The text with a heading added (empty) where it belongs in the usual order; unchanged when it is already there. Returns the new text and where the cursor goes. */
export function withHeading(text: string, key: BriefKey): { text: string; cursor: number } {
  const meta = BRIEF_HEADINGS.find((h) => h.key === key)!;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((l) => headingLine(l) === key);
  if (at >= 0) return { text: lines.join('\n'), cursor: lines.slice(0, at + 1).join('\n').length };
  // Insert before the first existing heading that comes later in the usual order.
  const order = BRIEF_HEADINGS.map((h) => h.key);
  const later = lines.findIndex((l) => { const k = headingLine(l); return k !== undefined && order.indexOf(k) > order.indexOf(key); });
  const block = `## ${meta.heading}\n`;
  if (later >= 0) {
    const head = lines.slice(0, later).join('\n');
    const tail = lines.slice(later).join('\n');
    const prefix = head ? `${head.replace(/\n+$/, '')}\n\n` : '';
    return { text: `${prefix}${block}\n${tail}`, cursor: (prefix + block).length - 1 };
  }
  const base = text.replace(/\s+$/, '');
  const prefix = base ? `${base}\n\n` : '';
  return { text: `${prefix}${block}`, cursor: (prefix + block).length };
}

/** The empty template: every heading, so a blank field still teaches the structure. */
export const BRIEF_TEMPLATE = BRIEF_HEADINGS.filter((h) => h.key !== 'extra').map((h) => `## ${h.heading}\n`).join('\n');
