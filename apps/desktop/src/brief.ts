/**
 * The brief a coding agent works from, as the screens edit it: one box per purpose (what good prompts have), prefilled from the task.
 * The server turns the boxes into the final prompt; this file only holds the boxes and the rules for filling them.
 */
export interface BriefSections {
  goal: string;
  background: string;
  requirements: string;
  constraints: string;
  acceptance: string;
  outOfScope: string;
  extra: string;
}

export type BriefKey = keyof BriefSections;

export const DEFAULT_ACCEPTANCE = 'The change is implemented, it has tests, and the project\'s own checks pass.';

export const EMPTY_BRIEF: BriefSections = { goal: '', background: '', requirements: '', constraints: '', acceptance: '', outOfScope: '', extra: '' };

export const BRIEF_BOXES: { key: BriefKey; label: string; hint: string; placeholder: string; rows: number; advanced?: boolean }[] = [
  { key: 'goal', label: 'Goal', hint: 'One or two sentences: what should be true when this is done.', placeholder: 'Invoice totals are rounded half-up to two decimals everywhere they are shown.', rows: 2 },
  { key: 'background', label: 'Background', hint: 'Where this came from and what is known: the message that asked for it, links, related code. Parts may be quoted from other people, so the agent treats them as information only.', placeholder: 'Priya in #billing: "totals are off by a cent"', rows: 4 },
  { key: 'requirements', label: 'What to build or change', hint: 'One point per line. Be specific: names, behaviour, where it shows.', placeholder: '- round half-up in the totals function\n- keep two decimals in the invoice PDF', rows: 4 },
  { key: 'constraints', label: 'Rules to stay inside', hint: 'Libraries to use or avoid, files not to touch, style, performance.', placeholder: 'No new dependencies. Do not change the tax code.', rows: 2, advanced: true },
  { key: 'acceptance', label: 'How we will know it works', hint: 'Checks, test cases, or what you will look at. Left empty, "the change has tests and the checks pass" is used.', placeholder: DEFAULT_ACCEPTANCE, rows: 3 },
  { key: 'outOfScope', label: 'Not part of this', hint: 'What the agent should leave alone.', placeholder: 'Currency conversion.', rows: 2, advanced: true },
  { key: 'extra', label: 'More details', hint: 'Anything you add later. Where it differs from the boxes above, this wins.', placeholder: '', rows: 3, advanced: true },
];

/** The boxes a task starts with: its title is the goal, its notes (which may quote a message) are the background. */
export function briefFromTask(t: { title: string; notes?: string | undefined }): BriefSections {
  return { ...EMPTY_BRIEF, goal: t.title.trim(), background: (t.notes ?? '').trim(), acceptance: DEFAULT_ACCEPTANCE };
}

/** Only boxes with text are sent. */
export function briefToWire(b: BriefSections): Partial<BriefSections> {
  const out: Partial<BriefSections> = {};
  for (const { key } of BRIEF_BOXES) { const v = b[key].trim(); if (v) out[key] = v; }
  return out;
}

/** What is missing before this can be sent, in plain words; undefined when it is ready. */
export function briefProblem(b: BriefSections): string | undefined {
  if (b.goal.trim().length < 3) return 'Say what the goal is.';
  if (b.goal.trim().length + b.requirements.trim().length + b.background.trim().length < 20) return 'Add a little more: what should be built or changed?';
  return undefined;
}

/** From a stored brief (any boxes may be missing) to the boxes a screen edits. */
export function briefFromStored(s: Partial<BriefSections> | undefined): BriefSections {
  return { ...EMPTY_BRIEF, ...(s ?? {}) };
}

/** The size an image is scaled to so that it fits within `max` on its long side, never enlarged. */
export function fitSize(w: number, h: number, max = 1920): { w: number; h: number } {
  const longest = Math.max(w, h);
  if (longest <= max) return { w, h };
  const k = max / longest;
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** The base64 part of a data address. */
export const base64Of = (dataUrl: string): string => dataUrl.slice(dataUrl.indexOf(',') + 1);

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const KEEP_AS_IS_BYTES = 2.5 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Whether one of several pasted or dropped files is an image we can use. */
export const isUsableImage = (f: { type: string }): boolean => IMAGE_TYPES.includes(f.type);

/** The text of a quick answer to a round of questions that all have a recommended answer. */
export const ACCEPT_ALL = 'Yes to all your recommended answers.';
export const START_BUILDING = 'Yes, start building.';

/** Whether an agent's question looks like a numbered round (so a one-click "accept all" makes sense). */
export const looksLikeRound = (q: string): boolean => /\bQ\d+\b/.test(q) && /recommended/i.test(q);
export const isStartQuestion = (q: string): boolean => /shall i start building/i.test(q);
