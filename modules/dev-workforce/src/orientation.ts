/**
 * Every build starts by reading the repository it works in. JARVIS finds the repository's own guidance (its rules, architecture notes,
 * workflow and pull request template), tells the agent exactly which files, and afterwards checks from the agent's own tool calls which of
 * them it really opened. The reviewers get the same rules, so a change that ignores the repository's architecture or lifecycle is caught.
 */
import { isAbsolute, relative, resolve } from 'node:path';

export type GuidanceKind = 'rules' | 'architecture' | 'lifecycle' | 'docs';
export interface GuidanceFile { path: string; kind: GuidanceKind }

const RULES: { re: RegExp; kind: GuidanceKind; rank: number }[] = [
  { re: /^(AGENTS|CLAUDE)\.md$/i, kind: 'rules', rank: 0 },
  { re: /^\.(claude|cursor)\/rules\/[^/]+\.(md|mdc)$/i, kind: 'rules', rank: 1 },
  { re: /^\.github\/copilot-instructions\.md$/i, kind: 'rules', rank: 1 },
  { re: /^(docs\/)?ARCHITECTURE\.md$/i, kind: 'architecture', rank: 2 },
  { re: /^docs\/(architecture|design|structure|conventions|standards)[^/]*\.md$/i, kind: 'architecture', rank: 2 },
  { re: /^docs\/(architecture|adr|decisions)\/[^/]+\.md$/i, kind: 'architecture', rank: 4 },
  { re: /^(GLOSSARY|CONTEXT)\.md$/i, kind: 'architecture', rank: 3 },
  { re: /^CONTRIBUTING\.md$/i, kind: 'lifecycle', rank: 3 },
  { re: /^docs\/(contributing|workflow|lifecycle|development|release|process)[^/]*\.md$/i, kind: 'lifecycle', rank: 3 },
  { re: /^\.github\/(pull_request_template|PULL_REQUEST_TEMPLATE)\.md$/, kind: 'lifecycle', rank: 3 },
  { re: /^README(\.md)?$/i, kind: 'docs', rank: 5 },
];

/** From the repository's file list, the guidance a developer should read first, most important first, at most `max`. */
export function findGuidance(files: readonly string[], max = 12): GuidanceFile[] {
  const out: (GuidanceFile & { rank: number })[] = [];
  for (const raw of files) {
    const path = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    if (path.includes('node_modules/') || path.startsWith('.git/')) continue;
    const hit = RULES.find((r) => r.re.test(path));
    if (hit) out.push({ path, kind: hit.kind, rank: hit.rank });
  }
  // Nested rule files (packages/api/AGENTS.md) count too: they apply to that part of the repository.
  for (const raw of files) {
    const path = raw.replace(/\\/g, '/');
    if (/\/(AGENTS|CLAUDE)\.md$/i.test(path) && !path.includes('node_modules/') && !out.some((o) => o.path === path)) out.push({ path, kind: 'rules', rank: 1 });
  }
  return out.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path)).slice(0, max).map(({ path, kind }) => ({ path, kind }));
}

/** The section of the agent's prompt that makes it orient itself before it changes anything. */
export function orientationSection(found: readonly GuidanceFile[]): string {
  const list = found.length
    ? ['The repository\'s own guidance. Read these first, in this order:', ...found.map((f) => `- ${f.path} (${f.kind})`)]
    : ['This repository has no written guidance files, so its code is the guidance: read it closely.'];
  return [
    'ORIENT FIRST. Before you change any file:',
    ...list,
    '1. Map the codebase. Look at the top-level layout, the package or module closest to this task, and how one similar existing feature is built from its entry point through every layer to its tests. Reuse that shape.',
    '2. Follow the repository\'s architecture. Put code in the layer and module where its documents and existing code put it. Use its existing helpers, naming, error handling and test style. Do not add a new layer, framework, dependency or pattern.',
    '3. Follow the repository\'s lifecycle. Do the steps its documents say a change needs (for example tests first, a migration, a decision record, a docs or changelog update, the pull request template) and run the checks it names.',
    '4. Begin your reply with one line: "Oriented: <the guidance files you read>; following: <the existing feature or pattern you are mirroring>".',
    '5. If the repository\'s documents conflict with this task, or the task cannot be done within its architecture, stop and ask (see NEEDS_INPUT below) instead of working around it.',
  ].join('\n');
}

/** The guidance files the agent really opened, from the paths of its Read calls (absolute or relative to the worktree). */
export function guidanceRead(found: readonly { path: string }[], readPaths: readonly string[], worktree: string): string[] {
  const root = resolve(worktree);
  const opened = new Set<string>();
  for (const p of readPaths) {
    const abs = isAbsolute(p) ? resolve(p) : resolve(root, p);
    const rel = relative(root, abs).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..')) opened.add(rel.toLowerCase());
  }
  return found.map((f) => f.path).filter((p) => opened.has(p.toLowerCase()));
}

export interface Orientation { found: string[]; read: string[]; warning?: string }

/** What to show the owner: which guidance existed, which of it the agent opened, and a plain warning when it opened none. */
export function orientationReport(found: readonly { path: string }[], readPaths: readonly string[], worktree: string): Orientation {
  const read = guidanceRead(found, readPaths, worktree);
  const base: Orientation = { found: found.map((f) => f.path), read };
  if (found.length > 0 && read.length === 0) return { ...base, warning: `The agent did not open any of the repository's guidance files (${found.slice(0, 3).map((f) => f.path).join(', ')}). Check that its change follows the repository's architecture.` };
  return base;
}

/** A short plain line for the screens. */
export function orientationLine(o: Orientation | undefined): string | undefined {
  if (!o) return undefined;
  if (o.found.length === 0) return 'No guidance files in this repository; the agent studied its code.';
  return `Read ${o.read.length} of ${o.found.length} guidance files${o.read.length ? ': ' + o.read.slice(0, 3).join(', ') + (o.read.length > 3 ? '…' : '') : ''}.`;
}

/** The part of the repository's rules that reviewers get: the most important files, cut to a size a review can carry. */
export function guidanceExcerpt(files: { path: string; text: string }[], maxChars = 6000): string {
  const out: string[] = [];
  let left = maxChars;
  for (const f of files) {
    if (left <= 200) break;
    const text = f.text.trim().slice(0, Math.min(left - 80, 3000));
    out.push(`### ${f.path}\n${text}`);
    left -= text.length + f.path.length + 10;
  }
  return out.join('\n\n');
}
