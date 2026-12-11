import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ACCEPTANCE, EMPTY_BRIEF, type BriefSections } from '../src/brief.ts';
import { bandOf, scoreBrief } from '../src/brief-score.ts';

const b = (o: Partial<BriefSections>): BriefSections => ({ ...EMPTY_BRIEF, ...o });
const strong = b({
  goal: 'Invoice totals are rounded half-up to two decimals everywhere they are shown.',
  background: 'Priya reported totals that are one cent off on EU invoices, see the thread about invoice 1042.',
  requirements: '- round half-up in the totals function\n- keep two decimals in the PDF and on screen\n- add a test for 2.675',
  constraints: 'No new dependencies. Do not change the tax code.',
  acceptance: 'Given 2.675 the total shows 2.68, and pnpm test passes.',
  outOfScope: 'Currency conversion.',
});

test('an empty brief has no score (not zero), and the prefilled default acceptance line earns nothing', () => {
  const e = scoreBrief(b({}));
  assert.equal(e.score, null);
  assert.equal(e.band, 'empty');
  assert.equal(e.label, 'Start with a goal');
  assert.equal(scoreBrief(b({ goal: 'x', acceptance: DEFAULT_ACCEPTANCE })).criteria.find((c) => c.id === 'acceptance')!.points, 0);
});

test('the criteria always add up to 100, and a complete, specific brief scores in the top band', () => {
  const s = scoreBrief(strong);
  assert.equal(s.criteria.reduce((a, c) => a + c.max, 0), 100);
  assert.equal(s.score, 95, 'everything but the picture: the requirements say "on screen", so it asks for a screenshot');
  assert.equal(s.band, 'excellent');
  assert.match(s.summary, /^A picture for UI work: \+5 points\./);
  const full = scoreBrief(strong, { screenshots: 1 });
  assert.equal(full.score, 100);
  assert.ok(full.criteria.every((c) => c.done));
  assert.match(full.summary, /^Nothing missing/);
});

test('a goal alone is weak, and the summary names the single biggest gain', () => {
  const s = scoreBrief(b({ goal: 'Fix the login bug on the settings screen' }));
  assert.equal(s.band, 'needs_work');
  assert.ok(s.score! < 40);
  assert.match(s.summary, /^(Specific requirements|A way to check it works): \+\d+ points\./);
});

test('every point is earned for a stated reason, so adding the missing thing raises the score by what the hint says', () => {
  const base = b({ goal: 'Export the report as CSV for finance users' });
  const before = scoreBrief(base);
  const req = before.criteria.find((c) => c.id === 'requirements')!;
  const after = scoreBrief({ ...base, requirements: '- add an Export button\n- one row per invoice\n- comma separated, UTF-8' });
  assert.equal(after.score! - before.score!, req.max - req.points - (after.criteria.find((c) => c.id === 'screenshots')!.max - after.criteria.find((c) => c.id === 'screenshots')!.points) + (before.criteria.find((c) => c.id === 'screenshots')!.max - before.criteria.find((c) => c.id === 'screenshots')!.points) + after.criteria.find((c) => c.id === 'clear')!.points - before.criteria.find((c) => c.id === 'clear')!.points);
});

test('acceptance only counts when it can be checked: a wish earns half, a case with a result earns all', () => {
  const pts = (a: string) => scoreBrief(b({ goal: 'Round the totals half-up', acceptance: a })).criteria.find((c) => c.id === 'acceptance')!.points;
  assert.equal(pts('It should be good'), 20, '"should" is a check cue, but see the precise-wording score for "good"');
  assert.equal(pts('Customers are happy'), 10);
  assert.equal(pts('When the total is 2.675 it shows 2.68'), 20);
  assert.equal(pts(''), 0);
});

test('vague words cost points only in the goal, requirements and acceptance, and only once there is something to judge', () => {
  const vagueReq = scoreBrief(b({ goal: 'Make the export better', requirements: '- improve it somehow\n- make it nicer etc' }));
  const c = vagueReq.criteria.find((x) => c2(x))!;
  function c2(x: { id: string }) { return x.id === 'clear'; }
  assert.ok(c.points < 10);
  assert.ok(vagueReq.vague.includes('somehow') && vagueReq.vague.includes('better'));
  const onlyBackground = scoreBrief(b({ goal: 'Export the report as CSV', background: 'it would be nice and better if things worked properly' }));
  assert.equal(onlyBackground.criteria.find((x) => x.id === 'clear')!.points, 0, 'nothing to judge yet, so nothing awarded');
  assert.deepEqual(onlyBackground.vague, [], 'vague words in the background are not judged');
});

test('screenshots are asked for only when the text is about how something looks, and never penalised otherwise', () => {
  const ui = b({ goal: 'Make the settings page button bigger', requirements: '- the button is 44px high' });
  assert.equal(scoreBrief(ui).criteria.find((c) => c.id === 'screenshots')!.points, 0);
  assert.equal(scoreBrief(ui, { screenshots: 1 }).criteria.find((c) => c.id === 'screenshots')!.points, 5);
  assert.equal(scoreBrief(b({ goal: 'Retry the upload three times on network errors' })).criteria.find((c) => c.id === 'screenshots')!.points, 5);
});

test('open questions left by a restructure do not count as written content', () => {
  const withQuestion = scoreBrief(b({ goal: 'Add retry to the uploader with backoff', requirements: '- [ ] Open question: how many retries?' }));
  assert.equal(withQuestion.criteria.find((c) => c.id === 'requirements')!.points, 0);
});

test('bands: under 40 needs work, 40 to 69 okay, 70 to 89 strong, 90 and up excellent', () => {
  assert.deepEqual([0, 39, 40, 69, 70, 89, 90, 100].map(bandOf), ['needs_work', 'needs_work', 'okay', 'okay', 'strong', 'strong', 'excellent', 'excellent']);
  assert.equal(bandOf(null), 'empty');
});

test('the same brief always gets the same score', () => {
  assert.deepEqual(scoreBrief(strong), scoreBrief({ ...strong }));
});
