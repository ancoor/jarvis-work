import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EMPTY_BRIEF, type BriefSections } from '../src/brief.ts';
import { BRIEF_HEADINGS, BRIEF_TEMPLATE, briefToText, missingHeadings, textToBrief, withHeading } from '../src/brief-text.ts';

const sample: BriefSections = { goal: 'Round invoice totals half-up.', background: 'Priya wrote:\n"totals are off by a cent"', requirements: '- round in totals()\n- keep two decimals', constraints: 'No new dependencies.', acceptance: 'Given 2.675 the total shows 2.68.', outOfScope: 'Currency conversion.', extra: 'Added later: also the PDF.' };

test('the boxes become one text with fixed headings, empty boxes left out, and come back exactly', () => {
  const text = briefToText(sample);
  assert.match(text, /^## Goal\nRound invoice totals half-up\.\n\n## Background\n/);
  assert.ok(text.includes('## Acceptance criteria\n'), 'the heading for acceptance is written out in words');
  assert.deepEqual(textToBrief(text), sample);
  assert.equal(briefToText({ ...EMPTY_BRIEF, goal: 'Only a goal' }), '## Goal\nOnly a goal');
  assert.deepEqual(textToBrief('## Goal\nOnly a goal'), { ...EMPTY_BRIEF, goal: 'Only a goal' });
});

test('text typed before any heading is the goal; headings are case-insensitive; a heading written twice is joined', () => {
  assert.deepEqual(textToBrief('Fix the login bug'), { ...EMPTY_BRIEF, goal: 'Fix the login bug' });
  assert.equal(textToBrief('intro line\n## Goal\nreal goal').goal, 'intro line\nreal goal');
  assert.equal(textToBrief('## GOAL\nA\n## requirements\n- x\n## Requirements\n- y').requirements, '- x\n- y');
  assert.equal(textToBrief('## Goal\r\nWindows line endings\r\n## Constraints\r\nNone').constraints, 'None');
});

test('a ## line that is not one of the headings stays as text of its section, and a quoted line that IS a heading cannot split it', () => {
  const quoted: BriefSections = { ...EMPTY_BRIEF, goal: 'Do it', background: 'Sam wrote:\n## Notes for Sam\n## Goal\nship it friday\n  ## Requirements' };
  const text = briefToText(quoted);
  assert.equal(text.match(/^## Goal$/gm)?.length, 1, 'only the real Goal heading is a heading');
  assert.deepEqual(textToBrief(text), quoted, 'the quoted heading line comes back exactly as it was');
  assert.equal(textToBrief('## Goal\nx\n## Notes for Sam\ny').goal, 'x\n## Notes for Sam\ny');
});

test('round trip never loses text, for many shapes of boxes, including odd whitespace and heading look-alikes', () => {
  const pieces = ['plain', '- a\n- b', '## Goal', '## Out of scope', '\\## Goal', 'line\n\n\nline', '## Something else', '  ## Background', '# one hash', '##Goal', '## goal '];
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < 400; i++) {
    const b = { ...EMPTY_BRIEF };
    for (const { key } of BRIEF_HEADINGS) if (rnd() < 0.6) b[key] = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pieces[Math.floor(rnd() * pieces.length)]).join('\n').trim();
    const back = textToBrief(briefToText(b));
    for (const { key } of BRIEF_HEADINGS) assert.equal(back[key], b[key].trim(), `${key} survived for ${JSON.stringify(b)}`);
  }
});

test('the template shows every heading but "More details"; missing headings and "add section" put a heading where it belongs', () => {
  assert.deepEqual([...BRIEF_TEMPLATE.matchAll(/^## (.+)$/gm)].map((m) => m[1]), BRIEF_HEADINGS.filter((h) => h.key !== 'extra').map((h) => h.heading));
  assert.deepEqual(missingHeadings('## Goal\nx\n## Requirements\n- y'), ['Background', 'Constraints', 'Acceptance criteria', 'Out of scope', 'More details']);
  const added = withHeading('## Goal\nx\n\n## Requirements\n- y', 'background');
  assert.equal(added.text, '## Goal\nx\n\n## Background\n\n## Requirements\n- y');
  assert.equal(added.text.slice(0, added.cursor).endsWith('## Background'), true, 'the cursor goes right after the new heading');
  assert.equal(withHeading('## Goal\nx', 'acceptance').text, '## Goal\nx\n\n## Acceptance criteria\n');
  assert.equal(withHeading('', 'goal').text, '## Goal\n');
  assert.equal(withHeading('## Goal\nx', 'goal').text, '## Goal\nx', 'already there, unchanged');
});
