/**
 * Manual end-to-end check of the development workforce with the real Claude Code, on a scratch repository:
 *   node --experimental-strip-types apps/api/scripts/try-dev.ts
 * Uses one short run of your signed-in Claude Code. Creates and deletes a temporary git repo.
 */
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveClaudeBinary } from '@jarvis/ai-provider-manager';
import { DevTaskService, claudeDeveloper, exec, type DevTask } from '@jarvis/dev-workforce';

const dir = await mkdtemp(join(tmpdir(), 'jdev-try-'));
const repo = join(dir, 'scratch');
await exec('git', ['init', '-b', 'main', repo]);
await exec('git', ['config', 'user.email', 't@t'], { cwd: repo });
await exec('git', ['config', 'user.name', 't'], { cwd: repo });
await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'scratch', scripts: { test: 'node --test' } }));
await writeFile(join(repo, 'add.js'), 'exports.add = (a, b) => a - b;\n');
await exec('git', ['add', '-A'], { cwd: repo });
await exec('git', ['commit', '-m', 'init'], { cwd: repo });

const rows: DevTask[] = [];
const svc = new DevTaskService({
  repo: {
    create: async (_u, t) => { const x = { ...t, id: 't1', createdAt: '', updatedAt: '' }; rows.push(x); return { ...x }; },
    get: async () => rows[0], list: async () => rows.map((r) => ({ ...r })),
    update: async (_u, _id, p) => { Object.assign(rows[0]!, p.status ? { status: p.status } : {}, p.phase ? { phase: p.phase } : {}, p.result ? { result: p.result } : {}, p.error !== undefined ? { error: p.error } : {}); },
  },
  exec,
  developer: claudeDeveloper(resolveClaudeBinary(), 'haiku'),
  reviewer: async () => JSON.stringify({ verdict: 'approve', summary: 'stub reviewer (not a real review)', issues: [] }),
  mode: async () => 'paid',
  agentTimeoutMs: 5 * 60_000,
});
const t = await svc.create('u', {
  repoPath: repo,
  title: 'Fix add',
  instructions: 'The function add in add.js subtracts instead of adding. Fix it, and add a test file add.test.js using node:test that checks add(2, 3) is 5. Run the tests to confirm.',
  checks: ['node --test'],
});
console.log('worktree', t.worktreePath);
await svc.finished(t.id);
const done = await svc.get('u', t.id);
console.log('status:', done.status, done.error ?? '');
console.log('agent said:', done.result.agent?.summary?.slice(0, 300));
console.log('changed:', done.result.changedFiles);
console.log('checks:', done.result.checks?.map((c) => `${c.command}=${c.passed}`));
console.log('reasons:', done.result.reasons);
console.log('add.js in worktree:', (await readFile(join(t.worktreePath, 'add.js'), 'utf8')).trim());
console.log('add.js in owner checkout (must be unchanged):', (await readFile(join(repo, 'add.js'), 'utf8')).trim());
await svc.discard('u', t.id);
