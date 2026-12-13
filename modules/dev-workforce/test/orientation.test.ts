import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findGuidance, guidanceExcerpt, guidanceRead, orientationLine, orientationReport, orientationSection } from '../src/orientation.ts';

const files = ['src/a.ts', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/architecture/overview.md', 'docs/adr/0001-use-postgres.md', 'docs/product/Spec.md', '.github/pull_request_template.md', 'CONTRIBUTING.md', 'packages/api/AGENTS.md', 'node_modules/x/README.md', 'GLOSSARY.md', 'docs/workflow.md'];

test('the repository\'s own guidance is found, rules first, then architecture and lifecycle, then the readme; dependencies are ignored', () => {
  const g = findGuidance(files);
  assert.deepEqual(g.slice(0, 3).map((x) => x.path), ['AGENTS.md', 'CLAUDE.md', 'packages/api/AGENTS.md']);
  assert.ok(g.some((x) => x.path === 'docs/architecture/overview.md' && x.kind === 'architecture'));
  assert.ok(g.some((x) => x.path === '.github/pull_request_template.md' && x.kind === 'lifecycle'));
  assert.ok(g.some((x) => x.path === 'docs/workflow.md' && x.kind === 'lifecycle'));
  assert.ok(g.some((x) => x.path === 'CONTRIBUTING.md'));
  assert.equal(g[g.length - 1]!.path, 'README.md', 'the readme is last');
  assert.ok(!g.some((x) => x.path.includes('node_modules')));
  assert.ok(!g.some((x) => x.path === 'src/a.ts' || x.path === 'docs/product/Spec.md'));
  assert.equal(findGuidance(files, 3).length, 3);
  assert.deepEqual(findGuidance(['src/a.ts']), []);
});

test('the prompt makes the agent map the code, follow the architecture and the lifecycle, and say what it read; with no guidance files it is told to study the code', () => {
  const p = orientationSection(findGuidance(files));
  assert.match(p, /^ORIENT FIRST/);
  assert.match(p, /- AGENTS\.md \(rules\)/);
  assert.match(p, /Map the codebase/);
  assert.match(p, /Follow the repository's architecture/);
  assert.match(p, /Follow the repository's lifecycle/);
  assert.match(p, /Oriented: /);
  assert.match(p, /NEEDS_INPUT/);
  const none = orientationSection([]);
  assert.match(none, /no written guidance files, so its code is the guidance/);
  assert.ok(!/- .* \(rules\)/.test(none));
});

test('which guidance files the agent really opened is read from the paths of its Read calls, absolute or relative, in any case', () => {
  const found = findGuidance(files);
  const wt = 'D:\\work\\proj-wt';
  const read = guidanceRead(found, ['D:\\work\\proj-wt\\AGENTS.md', 'docs/architecture/overview.md', 'D:\\elsewhere\\CLAUDE.md', 'D:\\work\\proj-wt\\src\\a.ts', '../outside/README.md'], wt);
  assert.deepEqual(read, ['AGENTS.md', 'docs/architecture/overview.md']);
  assert.deepEqual(guidanceRead(found, ['agents.MD'], wt), ['AGENTS.md']);
});

test('opening none of the guidance is a plain warning; opening some is a short line; no guidance is not a warning', () => {
  const found = findGuidance(files);
  const none = orientationReport(found, ['src/a.ts'], 'D:\\wt');
  assert.deepEqual(none.read, []);
  assert.match(none.warning!, /did not open any of the repository's guidance files \(AGENTS\.md, CLAUDE\.md, packages\/api\/AGENTS\.md\)/);
  const some = orientationReport(found, ['AGENTS.md', 'docs/workflow.md'], 'D:\\wt');
  assert.equal(some.warning, undefined);
  assert.equal(orientationLine(some), `Read 2 of ${found.length} guidance files: AGENTS.md, docs/workflow.md.`);
  assert.equal(orientationLine(orientationReport([], [], 'D:\\wt')), 'No guidance files in this repository; the agent studied its code.');
  assert.equal(orientationReport([], [], 'D:\\wt').warning, undefined);
  assert.equal(orientationLine(undefined), undefined);
});

test('reviewers get the repository\'s rules, cut to a size a review can carry', () => {
  const ex = guidanceExcerpt([{ path: 'AGENTS.md', text: 'Use hexagonal architecture.\n'.repeat(50) }, { path: 'docs/architecture/overview.md', text: 'x'.repeat(5000) }, { path: 'README.md', text: 'hello' }], 4000);
  assert.ok(ex.startsWith('### AGENTS.md\nUse hexagonal'));
  assert.ok(ex.length <= 4200);
  assert.ok(ex.includes('### docs/architecture/overview.md'));
  assert.equal(guidanceExcerpt([]), '');
});
