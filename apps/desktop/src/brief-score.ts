/**
 * "How complete is this brief?" out of 100, worked out on the owner's device as they type: no model, no cost, the same answer every time.
 * It measures completeness (is each thing a good brief needs present and specific?), not quality, and says so. Open questions the
 * restructure step left (`- [ ] ...`) and the prefilled default acceptance line do not count as content.
 */
import { DEFAULT_ACCEPTANCE, type BriefKey, type BriefSections } from './brief.ts';

export type Band = 'empty' | 'needs_work' | 'okay' | 'strong' | 'excellent';

export interface Criterion {
  id: 'goal' | 'context' | 'requirements' | 'acceptance' | 'scope' | 'clear' | 'screenshots';
  name: string;
  points: number;
  max: number;
  done: boolean;
  /** What would earn the missing points, in plain words. */
  hint: string;
  /** The section that would earn them, for an "Add section" button. */
  section?: BriefKey;
}

export interface BriefScore {
  /** null while the brief is empty: an empty field is not a score of zero. */
  score: number | null;
  band: Band;
  label: string;
  criteria: Criterion[];
  /** The biggest single gain, as one line. */
  summary: string;
  /** The vague words found in the requirements and acceptance. */
  vague: string[];
}

export const BAND_LABEL: Record<Band, string> = { empty: 'Start with a goal', needs_work: 'Needs work', okay: 'Okay', strong: 'Strong', excellent: 'Excellent' };

export const bandOf = (score: number | null): Band => (score === null ? 'empty' : score >= 90 ? 'excellent' : score >= 70 ? 'strong' : score >= 40 ? 'okay' : 'needs_work');

const OPEN_QUESTION = /^\s*[-*]\s*\[ \]/;
/** Words that tell the agent nothing it can check. */
const VAGUE = /\b(better|nicer|improve[sd]?|somehow|etc\.?|and so on|properly|appropriate(ly)?|as needed|fix it|clean ?up|good|nice|optimi[sz]e|robust|simple|fast|make it work|stuff|things?)\b/gi;
const TESTABLE = /\b(when|then|given|should|must|expect(s|ed)?|assert|test(s|ed)?|passes|pass|returns?|shows?|displays?|renders?|equals?|status|error|throws?|exit code|pnpm|npm|run)\b|\d/i;
const UI_WORDS = /\b(ui|ux|screen|page|button|layout|style|styling|design|modal|dialog|form|css|visual|looks?|colou?r|icon|menu|dropdown|animation|responsive)\b/i;

const clean = (s: string): string => s.split('\n').filter((l) => !OPEN_QUESTION.test(l)).join('\n').trim();
const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;
/** Bullet, numbered or separate sentence-like lines count as items. */
const items = (s: string): number => s.split('\n').filter((l) => /^\s*([-*•]|\d+[.)])\s+\S/.test(l) || (words(l) >= 4 && !/^\s*$/.test(l))).length;

export function scoreBrief(b: BriefSections, opts: { screenshots?: number } = {}): BriefScore {
  const goal = clean(b.goal);
  const background = clean(b.background);
  const requirements = clean(b.requirements);
  const constraints = clean(b.constraints);
  const outOfScope = clean(b.outOfScope);
  const extra = clean(b.extra);
  const acceptance = clean(b.acceptance === DEFAULT_ACCEPTANCE ? '' : b.acceptance);
  const empty = !goal && !background && !requirements && !constraints && !outOfScope && !acceptance && !extra;

  const crit: Criterion[] = [];
  const add = (c: Omit<Criterion, 'done'>) => crit.push({ ...c, done: c.points >= c.max });

  const gw = words(goal);
  add({ id: 'goal', name: 'A clear goal', max: 20, points: gw >= 5 ? 20 : gw >= 2 ? 10 : goal ? 5 : 0, hint: 'Say in a sentence what should be true when this is done.', section: 'goal' });

  const ctx = background.length + extra.length;
  add({ id: 'context', name: 'Enough context', max: 15, points: ctx >= 60 ? 15 : ctx >= 20 ? 10 : ctx > 0 ? 5 : 0, hint: 'Where did this come from, and what does the agent need to know about it?', section: 'background' });

  const n = items(requirements);
  add({ id: 'requirements', name: 'Specific requirements', max: 20, points: n >= 3 ? 20 : n === 2 ? 14 : n === 1 ? 8 : 0, hint: 'List what to build or change, one point per line (aim for three or more).', section: 'requirements' });

  add({ id: 'acceptance', name: 'A way to check it works', max: 20, points: !acceptance ? 0 : TESTABLE.test(acceptance) ? 20 : 10, hint: 'Say how you will know it works: a case with its expected result, or a command that must pass.', section: 'acceptance' });

  add({ id: 'scope', name: 'Limits and scope', max: 10, points: (constraints ? 5 : 0) + (outOfScope ? 5 : 0), hint: 'Add the rules to stay inside, and what to leave alone.', section: constraints ? 'outOfScope' : 'constraints' });

  // Vague words are only judged where precision matters. With nothing to judge there is nothing to award.
  const judged = `${goal}\n${requirements}\n${acceptance}`;
  const vague = [...new Set((judged.match(VAGUE) ?? []).map((w) => w.toLowerCase()))];
  const judgeable = !!(requirements || acceptance);
  add({ id: 'clear', name: 'Precise wording', max: 10, points: judgeable ? Math.max(0, 10 - 4 * vague.length) : 0, hint: vague.length ? `Replace vague words (${vague.slice(0, 4).join(', ')}) with something checkable.` : 'Add requirements or a check so the wording can be judged.' });

  // Never a penalty for absent pictures: the points are simply earned unless the text is about how something looks.
  const uiWork = UI_WORDS.test(`${goal}\n${requirements}\n${background}`);
  add({ id: 'screenshots', name: 'A picture for UI work', max: 5, points: !uiWork || (opts.screenshots ?? 0) > 0 ? 5 : 0, hint: 'This looks like UI work: attach a screenshot of what you mean.' });

  const score = empty ? null : crit.reduce((a, c) => a + c.points, 0);
  const band = bandOf(score);
  const best = [...crit].filter((c) => !c.done).sort((a, b2) => (b2.max - b2.points) - (a.max - a.points))[0];
  const summary = empty ? BAND_LABEL.empty : best ? `${best.name}: +${best.max - best.points} points. ${best.hint}` : 'Nothing missing. Check it reads the way you mean it.';
  return { score, band, label: BAND_LABEL[band], criteria: crit, summary, vague };
}
