import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_STATUS_FAILURES, createBootMonitor, type BootDeps, type BootStatus } from '../src/boot.ts';
import type { Api } from '../src/api.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 2000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await wait(5); } };
const api = { health: async () => ({ ok: true, version: 't', setup: true }) } as unknown as Api;
const st = (stage: BootStatus['stage'], ms = 0, failed: BootStatus['failed'] = null): BootStatus => ({ stage, stageElapsedMs: ms, running: !failed, failed });

type Fake = BootDeps & { connects: number; aborted: number; retries: number };
function deps(over: Partial<BootDeps> & { status: BootDeps['status'] }): Fake {
  const d: Fake = {
    connects: 0, retries: 0, aborted: 0,
    retry: async () => { d.retries += 1; },
    connect: (signal) => { d.connects += 1; return new Promise<Api>((_, rej) => signal.addEventListener('abort', () => { d.aborted += 1; rej(new DOMException('x', 'AbortError')); })); },
    now: () => Date.now(),
    ...over,
  };
  return d;
}

test('the shown percent never decreases, even when the shell restarts a stage', async () => {
  const seq = [st('docker', 20_000), st('database', 0), st('docker', 0), st('docker', 0)];
  let i = 0;
  const d = deps({ status: async () => seq[Math.min(i++, seq.length - 1)]! });
  const m = createBootMonitor(d, { pollMs: 5, tickMs: 5 });
  const seen: number[] = [];
  m.subscribe(() => seen.push(m.get().pct));
  m.start();
  await until(() => i >= 4);
  m.stop();
  for (let k = 1; k < seen.length; k++) assert.ok(seen[k]! >= seen[k - 1]!, `${seen[k - 1]} -> ${seen[k]}`);
  assert.ok(seen.at(-1)! >= 55);
});

test('the API is only waited for once the shell reaches the engine stage', async () => {
  let stage: BootStatus['stage'] = 'docker';
  const d = deps({ status: async () => st(stage) });
  const m = createBootMonitor(d, { pollMs: 5 });
  m.start();
  await wait(40);
  assert.equal(d.connects, 0);
  stage = 'engine';
  await until(() => d.connects === 1);
  await wait(30);
  assert.equal(d.connects, 1, 'one wait, not one per poll');
  m.stop();
});

test('when the API answers the view is ready at 100 and polling stops', async () => {
  let polls = 0;
  const d = deps({ status: async () => { polls += 1; return st('engine'); }, connect: async () => api });
  const m = createBootMonitor(d, { pollMs: 5 });
  m.start();
  await until(() => m.get().kind === 'ready');
  const v = m.get();
  assert.equal(v.pct, 100);
  assert.equal(v.kind === 'ready' && v.needsSetup, false);
  await wait(20);
  const n = polls;
  await wait(40);
  assert.equal(polls, n);
  m.stop();
});

test('five rejected polls in a row show an internal failure', async () => {
  let calls = 0;
  const d = deps({ status: async () => { calls += 1; throw new Error('gone'); } });
  const m = createBootMonitor(d, { pollMs: 5 });
  m.start();
  await until(() => m.get().kind === 'failed');
  const v = m.get();
  assert.equal(v.kind === 'failed' && v.failKind, 'internal');
  assert.equal(calls, MAX_STATUS_FAILURES);
  m.stop();
});

test('one rejected poll between good ones does not fail the boot', async () => {
  let i = 0;
  const d = deps({ status: async () => { i += 1; if (i === 2) throw new Error('blip'); return st('docker', 1000); } });
  const m = createBootMonitor(d, { pollMs: 5 });
  m.start();
  await until(() => i >= 12);
  assert.equal(m.get().kind, 'booting');
  m.stop();
});

test('a failure from the shell aborts the health wait and shows its kind and detail', async () => {
  let failed = false;
  const d = deps({ status: async () => (failed ? st('engine', 0, { stage: 'engine', kind: 'engineExited', detail: 'code 1' }) : st('engine')) });
  const m = createBootMonitor(d, { pollMs: 5 });
  m.start();
  await until(() => d.connects === 1);
  failed = true;
  await until(() => m.get().kind === 'failed');
  const v = m.get();
  assert.ok(v.kind === 'failed' && v.failKind === 'engineExited' && v.detail === 'code 1' && v.stage === 'engine');
  await until(() => d.aborted === 1);
  m.stop();
});

test('retry calls the shell once, resumes polling and keeps the bar', async () => {
  let phase: 'fail' | 'run' = 'fail';
  const d = deps({ status: async () => (phase === 'fail' ? st('database', 0, { stage: 'database', kind: 'databaseTimeout', detail: 'x' }) : st('database', 0)) });
  const m = createBootMonitor(d, { pollMs: 5, tickMs: 5 });
  m.start();
  await until(() => m.get().kind === 'failed');
  phase = 'run';
  m.retry();
  assert.equal(m.get().kind, 'booting');
  await until(() => d.retries === 1);
  await wait(30);
  assert.equal(m.get().kind, 'booting');
  assert.ok(m.get().pct >= 55, 'the confirmed share is kept');
  m.retry();
  assert.equal(d.retries, 1, 'retry does nothing unless the boot has failed');
  m.stop();
});

test('a retry the shell rejects shows an internal failure', async () => {
  const d = deps({ status: async () => st('docker', 0, { stage: 'docker', kind: 'dockerMissing', detail: 'd' }), retry: async () => { throw new Error('no shell'); } });
  const m = createBootMonitor(d, { pollMs: 5 });
  m.start();
  await until(() => m.get().kind === 'failed');
  m.retry();
  await until(() => { const v = m.get(); return v.kind === 'failed' && v.failKind === 'internal'; });
  m.stop();
});

test('a warm start (checking, then engine) never shows the Docker stage', async () => {
  const seq = [st('checking', 100), st('checking', 600), st('engine', 0)];
  let i = 0;
  const d = deps({ status: async () => seq[Math.min(i++, seq.length - 1)]!, connect: async () => api });
  const m = createBootMonitor(d, { pollMs: 5, tickMs: 5 });
  const stages: string[] = [];
  const first = m.get();
  stages.push(first.kind === 'booting' ? first.stage : first.kind);
  m.subscribe(() => { const v = m.get(); stages.push(v.kind === 'booting' ? v.stage : v.kind); });
  m.start();
  await until(() => m.get().kind === 'ready');
  m.stop();
  assert.ok(!stages.includes('docker'), stages.join(','));
  assert.equal(stages[0], 'checking');
});

test('a failure reported while the shell still says running is not shown yet', async () => {
  let running = true;
  const d = deps({ status: async () => ({ stage: 'database', stageElapsedMs: 0, running, failed: { stage: 'database', kind: 'databaseTimeout', detail: 'x' } }) });
  const m = createBootMonitor(d, { pollMs: 5 });
  m.start();
  await wait(40);
  assert.equal(m.get().kind, 'booting');
  running = false;
  await until(() => m.get().kind === 'failed');
  m.stop();
});

test('cleanup: stop() aborts the pending API wait and no status call follows', async () => {
  let polls = 0;
  const d = deps({ status: async () => { polls += 1; return st('engine'); } });
  const m = createBootMonitor(d, { pollMs: 5, tickMs: 5 });
  m.start();
  await until(() => d.connects === 1);
  m.stop();
  assert.equal(d.aborted, 1, 'the abort signal fired');
  const at = polls;
  await wait(40);
  assert.equal(polls, at, 'no further polling');
  assert.equal(d.connects, 1);
});

test('a monitor stopped and started again (React StrictMode) still reaches ready', async () => {
  const d = deps({ status: async () => st('engine', 1000), connect: async () => api });
  const m = createBootMonitor(d, { pollMs: 5, tickMs: 5 });
  m.start();
  m.stop();
  m.start();
  await until(() => m.get().kind === 'ready');
  m.stop();
});
