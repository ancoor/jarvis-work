import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DevTaskService, exec, type Compactor, type DevRepo, type DevTask, type Developer, type DeveloperRequest, type SessionLimits } from '../src/index.ts';

async function makeRepo() {
  const dir = await mkdtemp(join(tmpdir(), 'jsess-'));
  const repo = join(dir, 'proj');
  await exec('git', ['init', '-b', 'main', repo], { timeoutMs: 30_000 });
  for (const a of [['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) await exec('git', a, { cwd: repo, timeoutMs: 15_000 });
  await writeFile(join(repo, 'a.txt'), 'one\n');
  await exec('git', ['add', '-A'], { cwd: repo, timeoutMs: 15_000 });
  await exec('git', ['commit', '-m', 'init'], { cwd: repo, timeoutMs: 15_000 });
  return repo;
}

function memoryRepo(phases: string[] = []): DevRepo & { rows: DevTask[] } {
  const rows: DevTask[] = [];
  return {
    rows,
    create: async (_u, t) => { const x: DevTask = { ...t, id: randomUUID(), number: rows.length + 1, createdAt: 'now', updatedAt: 'now' }; rows.push(x); return { ...x }; },
    get: async (_u, id) => rows.find((r) => r.id === id),
    list: async () => rows.map((r) => ({ ...r })),
    update: async (_u, id, p) => {
      const r = rows.find((x) => x.id === id)!;
      if (p.status) r.status = p.status;
      if (p.phase) { r.phase = p.phase; phases.push(p.phase); }
      if (p.result) r.result = structuredClone(p.result);
      if (p.error !== undefined) r.error = p.error ?? (undefined as never);
    },
  };
}

const approve = JSON.stringify({ verdict: 'approve', summary: 'ok', issues: [] });
const ok = 'node -e "process.exit(0)"';
const spec = (repoPath: string) => ({ repoPath, title: 'Add a file', instructions: 'Create b.txt containing the word new, and make sure the checks pass.', checks: [ok] });

/** A fake agent that records each request, writes a file so there is a change to commit, and reports a context size. */
function agent(sizes: number[], seen: DeveloperRequest[]): Developer {
  let n = 0;
  return async (r) => {
    seen.push(r);
    await writeFile(join(r.worktree, `f${++n}.txt`), 'x\n');
    return { ok: true, summary: `run ${n}`, sessionId: r.sessionId ?? 'none', contextTokens: sizes[Math.min(n - 1, sizes.length - 1)]! };
  };
}

function build(over: { developer?: Developer; compactor?: Compactor; limits?: Partial<SessionLimits>; phases?: string[] } = {}) {
  const phases = over.phases ?? [];
  const repo = memoryRepo(phases);
  let ids = 0;
  const svc = new DevTaskService({
    repo, exec, developer: over.developer ?? (async () => ({ ok: true, summary: 'x' })), reviewer: async () => approve, mode: async () => 'paid',
    newSessionId: () => `S${++ids}`, ...(over.compactor ? { compactor: over.compactor } : {}), ...(over.limits ? { sessionLimits: over.limits } : {}),
  });
  return { svc, repo, phases };
}

async function startAndFinish(svc: DevTaskService, repo: string) {
  const t = await svc.create('u', spec(repo));
  await svc.finished(t.id);
  return t;
}

test('every task has its own session: created by id on the first run, then resumed by the same id for each follow-up', async () => {
  const repo = await makeRepo();
  const seen: DeveloperRequest[] = [];
  const { svc } = build({ developer: agent([30_000], seen) });
  const a = await startAndFinish(svc, repo);
  const b = await startAndFinish(svc, repo);
  const first = await svc.get('u', a.id);
  assert.deepEqual([first.result.session!.id, first.result.session!.fresh, first.result.session!.runs, first.result.session!.contextTokens], ['S1', false, 1, 30_000]);
  assert.notEqual((await svc.get('u', b.id)).result.session!.id, 'S1', 'another task has another session');
  assert.deepEqual([seen[0]!.sessionId, seen[0]!.resume], ['S1', false]);
  await svc.followUp('u', a.id, 'Also add a second file.');
  await svc.finished(a.id);
  assert.deepEqual([seen[2]!.sessionId, seen[2]!.resume], ['S1', true], 'the follow-up resumed the same session');
  const after = (await svc.get('u', a.id)).result.session!;
  assert.deepEqual([after.id, after.runs, after.compactions, after.handoffs], ['S1', 2, 0, 0]);
});

test('a big session is compacted before the follow-up, with the loader phase shown, and keeps its id', async () => {
  const repo = await makeRepo();
  const seen: DeveloperRequest[] = [];
  const asked: string[] = [];
  const phases: string[] = [];
  const compactor: Compactor = async (r) => { asked.push(`${r.sessionId}|${r.focus}`); return { ok: true, preTokens: 70_000, postTokens: 14_000 }; };
  const { svc } = build({ developer: agent([70_000, 35_000], seen), compactor, phases });
  const t = await startAndFinish(svc, repo);
  assert.equal(asked.length, 0, 'the first run is never compacted');
  await svc.followUp('u', t.id, 'One more change please.');
  await svc.finished(t.id);
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /^S1\|Keep: the goal of this task \("Add a file"\)/);
  assert.ok(phases.includes('compacting'), 'the compacting phase was shown');
  assert.ok(!phases.includes('handoff'));
  const done = await svc.get('u', t.id);
  const s = done.result.session!;
  assert.deepEqual([s.id, s.compactions, s.handoffs, s.lastCompaction!.preTokens, s.lastCompaction!.postTokens], ['S1', 1, 0, 70_000, 14_000]);
  assert.equal(seen[1]!.resume, true, 'the agent then continued the same session');
  assert.ok(done.result.chat!.some((c) => c.role === 'system' && /Compacted this task's memory: about 70k tokens down to about 29k/.test(c.text)));
  assert.equal(done.status, 'ready');
});

test('a session that is already huge is handed over without compacting: a fresh id, the old one kept in history, and the summary leads the prompt', async () => {
  const repo = await makeRepo();
  const seen: DeveloperRequest[] = [];
  let compacted = 0;
  const phases: string[] = [];
  const { svc } = build({ developer: agent([130_000, 20_000], seen), compactor: async () => { compacted++; return { ok: true }; }, phases });
  const t = await startAndFinish(svc, repo);
  await svc.followUp('u', t.id, 'Now handle EU invoices as well.');
  await svc.finished(t.id);
  assert.equal(compacted, 0);
  assert.ok(phases.includes('handoff'));
  const s = (await svc.get('u', t.id)).result.session!;
  assert.deepEqual([s.id, s.handoffs, s.history.map((h) => [h.id, h.endedBecause]), s.fresh, s.handoffNote], ['S2', 1, [['S1', 'handoff']], false, undefined]);
  assert.deepEqual([seen[1]!.sessionId, seen[1]!.resume], ['S2', false], 'the new session is created, not resumed');
  assert.match(seen[1]!.prompt, /^HANDOFF\./);
  assert.match(seen[1]!.prompt, /Task: Add a file/);
  assert.match(seen[1]!.prompt, /Now handle EU invoices as well\./);
  const note = (await svc.get('u', t.id)).result.chat!.find((c) => c.role === 'system');
  assert.match(note!.text, /moved to a fresh one with a summary/);
});

test('if compacting leaves it still too big, it is handed over after all; if there is no compactor, an oversized session is handed over', async () => {
  const repo = await makeRepo();
  const phases: string[] = [];
  const still = build({ developer: agent([70_000, 20_000], []), compactor: async () => ({ ok: true, preTokens: 70_000, postTokens: 80_000 }), phases });
  const t = await startAndFinish(still.svc, repo);
  await still.svc.followUp('u', t.id, 'Change it again.');
  await still.svc.finished(t.id);
  assert.deepEqual(phases.filter((p) => p === 'compacting' || p === 'handoff'), ['compacting', 'handoff']);
  const s = (await still.svc.get('u', t.id)).result.session!;
  assert.deepEqual([s.id, s.compactions, s.handoffs], ['S2', 1, 1]);

  const none = build({ developer: agent([70_000, 20_000], []) });
  const t2 = await startAndFinish(none.svc, repo);
  await none.svc.followUp('u', t2.id, 'Again.');
  await none.svc.finished(t2.id);
  assert.equal((await none.svc.get('u', t2.id)).result.session!.handoffs, 1);
});

test('a compaction that fails is skipped when the session is moderately big, and becomes a handoff when it is nearly too big', async () => {
  const repo = await makeRepo();
  const failing: Compactor = async () => ({ ok: false, error: 'boom' });
  const mid = build({ developer: agent([65_000, 20_000], []), compactor: failing });
  const a = await startAndFinish(mid.svc, repo);
  await mid.svc.followUp('u', a.id, 'Again.');
  await mid.svc.finished(a.id);
  assert.deepEqual([(await mid.svc.get('u', a.id)).result.session!.handoffs, (await mid.svc.get('u', a.id)).status], [0, 'ready']);

  const big = build({ developer: agent([100_000, 20_000], []), compactor: failing });
  const b = await startAndFinish(big.svc, repo);
  await big.svc.followUp('u', b.id, 'Again.');
  await big.svc.finished(b.id);
  assert.equal((await big.svc.get('u', b.id)).result.session!.handoffs, 1);
});

test('a task from before sessions existed gets one on its next follow-up, starting from a summary of its history', async () => {
  const repo = await makeRepo();
  const seen: DeveloperRequest[] = [];
  const { svc, repo: rows } = build({ developer: agent([20_000], seen) });
  const t = await startAndFinish(svc, repo);
  const row = rows.rows.find((r) => r.id === t.id)!;
  delete row.result.session;
  row.result.chat = [{ role: 'owner', text: 'The original request', at: 'x' }, { role: 'agent', text: 'I did the first part', at: 'x' }];
  await svc.followUp('u', t.id, 'Please continue.');
  await svc.finished(t.id);
  const s = (await svc.get('u', t.id)).result.session!;
  assert.ok(s.id.startsWith('S'));
  assert.deepEqual([seen.at(-1)!.resume, s.runs], [false, 1]);
  assert.match(seen.at(-1)!.prompt, /^HANDOFF\./);
  assert.match(seen.at(-1)!.prompt, /I did the first part/);
});

test('if Claude no longer has the session, the task moves to a new one from a summary and carries on', async () => {
  const repo = await makeRepo();
  const seen: DeveloperRequest[] = [];
  let calls = 0;
  const dev: Developer = async (r) => {
    seen.push(r);
    calls++;
    if (r.resume && calls === 2) return { ok: false, summary: '', error: 'No conversation found with session ID: S1' };
    await writeFile(join(r.worktree, `g${calls}.txt`), 'x\n');
    return { ok: true, summary: `run ${calls}`, contextTokens: 20_000 };
  };
  const { svc } = build({ developer: dev });
  const t = await startAndFinish(svc, repo);
  await svc.followUp('u', t.id, 'Again.');
  await svc.finished(t.id);
  const done = await svc.get('u', t.id);
  assert.equal(done.status, 'ready', done.error);
  assert.deepEqual([done.result.session!.id, done.result.session!.history.map((h) => h.endedBecause)], ['S2', ['lost']]);
  assert.deepEqual([seen.length, seen.at(-1)!.resume], [3, false]);
  assert.match(done.result.chat!.find((c) => c.role === 'system')!.text, /could not be found/);
});
