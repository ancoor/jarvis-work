import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACCEPT_ALL, DEFAULT_ACCEPTANCE, EMPTY_BRIEF, base64Of, briefFromStored, briefFromTask, briefProblem, briefToWire, fitSize, isStartQuestion, isUsableImage, looksLikeRound } from '../src/brief.ts';

test('a brief starts from the task: its title is the goal, its notes (which may quote a message) are the background, and the default check is stated', () => {
  const b = briefFromTask({ title: ' Send the Q3 report ', notes: 'From priya in #billing:\n"please send it"' });
  assert.deepEqual([b.goal, b.background, b.acceptance, b.requirements], ['Send the Q3 report', 'From priya in #billing:\n"please send it"', DEFAULT_ACCEPTANCE, '']);
  assert.equal(briefFromTask({ title: 'T' }).background, '');
});

test('only boxes with text are sent, trimmed', () => {
  assert.deepEqual(briefToWire({ ...EMPTY_BRIEF, goal: ' Do it ', requirements: '- a', extra: '   ' }), { goal: 'Do it', requirements: '- a' });
});

test('the brief says what is missing in plain words, and is ready once there is a goal and enough to act on', () => {
  assert.equal(briefProblem(EMPTY_BRIEF), 'Say what the goal is.');
  assert.match(briefProblem({ ...EMPTY_BRIEF, goal: 'Fix it' })!, /Add a little more/);
  assert.equal(briefProblem({ ...EMPTY_BRIEF, goal: 'Fix the header alignment on the Tasks screen' }), undefined);
  assert.equal(briefProblem({ ...EMPTY_BRIEF, goal: 'Fix it', requirements: '- align the header with the cards' }), undefined);
});

test('a stored brief with missing boxes fills the rest with empty text', () => {
  assert.deepEqual(briefFromStored({ goal: 'g' }), { ...EMPTY_BRIEF, goal: 'g' });
  assert.deepEqual(briefFromStored(undefined), EMPTY_BRIEF);
});

test('big pictures are scaled to fit, keeping their shape, and small ones are never enlarged; data addresses give their base64', () => {
  assert.deepEqual(fitSize(3840, 2160), { w: 1920, h: 1080 });
  assert.deepEqual(fitSize(1000, 4000, 2000), { w: 500, h: 2000 });
  assert.deepEqual(fitSize(800, 600), { w: 800, h: 600 });
  assert.equal(base64Of('data:image/png;base64,AAEC'), 'AAEC');
  assert.equal(isUsableImage({ type: 'image/webp' }), true);
  assert.equal(isUsableImage({ type: 'application/pdf' }), false);
});

test('a numbered round with recommendations offers one-click accept; the final "shall I start" offers one-click start; other questions offer neither', () => {
  const round = 'Q1 - Rounding: half-up?\nRecommended: yes\n\nQ2 - Scope?\nRecommended: EU too';
  assert.equal(looksLikeRound(round), true);
  assert.equal(looksLikeRound('Which database should the table go in?'), false);
  assert.equal(isStartQuestion('Shared understanding: ...\nShall I start building?'), true);
  assert.equal(isStartQuestion(round), false);
  assert.match(ACCEPT_ALL, /recommended answers/);
});
