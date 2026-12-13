import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDockerController, dockerScreen, initialLocal, restartSecondsLeft, timelineFor, type DockerLocal } from '../src/firstrun/docker.ts';
import type { FirstRunDeps } from '../src/firstrun/deps.ts';
import type { DockerState, DockerStatus, InstallStatus } from '../src/firstrun/types.ts';

const st = (state: DockerState): DockerStatus => ({ state, platform: 'windows', arch: 'x64' });
const inst = (over: Partial<InstallStatus> = {}): InstallStatus => ({ phase: 'idle', receivedBytes: 0, totalBytes: null, etaS: null, failKind: null, detail: null, ...over });
const loc = (over: Partial<DockerLocal> = {}): DockerLocal => ({ ...initialLocal(), ...over });
const screen = (s: DockerStatus | null, i: InstallStatus | null, l = loc(), now = 1000) => dockerScreen(s, i, l, now);

test('Docker running skips the screen entirely, whatever else is going on', () => {
  assert.equal(screen(st('running'), inst()).kind, 'skip');
  assert.equal(screen(st('running'), inst({ phase: 'failed', failKind: 'diskFull' })).kind, 'skip');
  assert.equal(screen(st('running'), null, loc({ selfInstall: true })).kind, 'skip', 'the self-install screen leaves on its own');
});

test('nothing is known yet: detecting; then missing asks for consent, installed starts', () => {
  assert.equal(screen(null, null).kind, 'detecting');
  assert.equal(screen(st('missing'), inst()).kind, 'consent');
  assert.deepEqual(screen(st('installedNotRunning'), inst()), { kind: 'waiting', installedOnly: true });
});

test('the install phases map to their screens', () => {
  assert.deepEqual(screen(st('missing'), inst({ phase: 'downloading', receivedBytes: 5, totalBytes: 10, etaS: 3 })), { kind: 'downloading', receivedBytes: 5, totalBytes: 10, etaS: 3 });
  assert.equal(screen(st('missing'), inst({ phase: 'installing' })).kind, 'installing');
  assert.deepEqual(screen(st('needsRestart'), inst({ phase: 'restartNeeded' })), { kind: 'restart', later: false, secondsLeft: null });
  assert.equal(screen(st('installedNotRunning'), inst({ phase: 'waiting' })).kind, 'waiting');
  assert.equal(screen(st('installedNotRunning'), inst({ phase: 'done' })).kind, 'skip');
});

test('a marker that says restart pending (a fresh launch) shows the restart screen without an install in memory', () => {
  assert.deepEqual(screen(st('needsRestart'), inst()), { kind: 'restart', later: false, secondsLeft: null });
});

test('a failure shows its kind; an unknown or missing kind reads as the installer failing', () => {
  assert.deepEqual(screen(st('missing'), inst({ phase: 'failed', failKind: 'adminDeclined', detail: 'x' })), { kind: 'fail', failKind: 'adminDeclined', detail: 'x' });
  assert.equal((screen(st('missing'), inst({ phase: 'failed' })) as { failKind: string }).failKind, 'installerFailed');
});

test('a retry hides the failure the shell still reports, for a moment only', () => {
  const l = loc({ starting: true, hideFailUntil: 4000 });
  const failed = inst({ phase: 'failed', failKind: 'downloadFailed' });
  assert.equal(screen(st('missing'), failed, l, 3000).kind, 'downloading');
  assert.equal(screen(st('missing'), failed, l, 4000).kind, 'fail', 'a failure that really repeats is shown again');
});

test('Install pressed shows the download at once, before the shell reports a phase', () => {
  assert.deepEqual(screen(st('missing'), inst(), loc({ starting: true })), { kind: 'downloading', receivedBytes: 0, totalBytes: null, etaS: null });
});

test('the self-install screen holds until Docker runs or the person goes back', () => {
  assert.equal(screen(st('missing'), inst(), loc({ selfInstall: true })).kind, 'selfInstall');
  assert.equal(screen(st('missing'), inst(), loc({ selfInstall: false })).kind, 'consent');
});

test('Later defers the restart; Restart now starts a 15 second countdown that stops at 0', () => {
  assert.deepEqual(screen(st('needsRestart'), inst({ phase: 'restartNeeded' }), loc({ restartLater: true })), { kind: 'restart', later: true, secondsLeft: null });
  assert.equal(restartSecondsLeft(1000, 1000), 15);
  assert.equal(restartSecondsLeft(1000, 6000), 10);
  assert.equal(restartSecondsLeft(1000, 40_000), 0);
  assert.deepEqual(screen(st('needsRestart'), inst({ phase: 'restartNeeded' }), loc({ restartLater: true, restartAt: 1000 }), 3000), { kind: 'restart', later: false, secondsLeft: 13 });
});

test('the mini timeline follows the install', () => {
  assert.deepEqual(timelineFor({ kind: 'downloading', receivedBytes: 0, totalBytes: null, etaS: null }), ['cur', 'later', 'later']);
  assert.deepEqual(timelineFor({ kind: 'installing' }), ['done', 'cur', 'later']);
  assert.deepEqual(timelineFor({ kind: 'waiting', installedOnly: false }), ['done', 'done', 'cur']);
  assert.equal(timelineFor({ kind: 'consent' }), null);
});

// ---- the controller, on a fake shell ----
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 2000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out'); await wait(3); } };

function shell(over: Partial<FirstRunDeps> & { status?: DockerStatus; install?: InstallStatus } = {}) {
  const sim = { status: over.status ?? st('missing'), install: over.install ?? inst() };
  const calls: string[] = [];
  const deps = {
    status: async () => ({ needed: true, step: 'docker', resumed: false, dockerRestartPending: false }),
    setStep: async () => {}, complete: async () => {}, systemCheck: async () => ({ rows: [] }),
    dockerStatus: async () => sim.status,
    installStart: async () => { calls.push('installStart'); sim.install = inst({ phase: 'downloading', receivedBytes: 1, totalBytes: 4 }); },
    installCancel: async () => { calls.push('installCancel'); sim.install = inst(); },
    installStatus: async () => sim.install,
    openDownloadPage: async () => { calls.push('openDownloadPage'); },
    dockerStart: async () => { calls.push('dockerStart'); sim.install = inst({ phase: 'waiting' }); },
    restartComputer: async () => { calls.push('restartComputer'); },
    closeApp: async () => { calls.push('closeApp'); },
    copyText: async () => {}, now: () => Date.now(),
    ...over,
  } as FirstRunDeps;
  return { deps, calls, sim };
}
const fast = { pollMs: 5, statusEveryMs: 5 };

test('controller: consent, Install, then Cancel returns to consent', async () => {
  const { deps, calls } = shell();
  const c = createDockerController(deps, fast);
  c.start();
  await until(() => c.get().screen.kind === 'consent');
  c.install();
  assert.equal(c.get().screen.kind, 'downloading', 'at once');
  await until(() => calls.includes('installStart'));
  await until(() => { const s = c.get().screen; return s.kind === 'downloading' && s.totalBytes === 4; });
  c.cancel();
  await until(() => c.get().screen.kind === 'consent');
  assert.deepEqual(calls.filter((x) => x.startsWith('install')), ['installStart', 'installCancel']);
  c.stop();
});

test('controller: Docker installed but not running is started once, by itself', async () => {
  const { deps, calls } = shell({ status: st('installedNotRunning') });
  const c = createDockerController(deps, fast);
  c.start();
  await until(() => calls.includes('dockerStart'));
  await wait(40);
  assert.equal(calls.filter((x) => x === 'dockerStart').length, 1);
  assert.equal(c.get().screen.kind, 'waiting');
  c.stop();
});

test('controller: it calls onDone once when Docker answers, and the self-install page can be reopened', async () => {
  const { deps, sim, calls } = shell();
  let done = 0;
  const c = createDockerController(deps, { ...fast, onDone: () => { done += 1; } });
  c.start();
  await until(() => c.get().screen.kind === 'consent');
  c.chooseSelfInstall();
  assert.equal(c.get().screen.kind, 'selfInstall');
  c.openPage();
  assert.equal(calls.filter((x) => x === 'openDownloadPage').length, 2);
  sim.status = st('running');
  await until(() => done === 1);
  await wait(30);
  assert.equal(done, 1);
  c.stop();
});

test('controller: a failed install shows its kind and Try again runs the install again', async () => {
  const { deps, sim, calls } = shell({ install: inst({ phase: 'failed', failKind: 'adminDeclined', detail: 'denied' }) });
  const c = createDockerController(deps, fast);
  c.start();
  await until(() => c.get().screen.kind === 'fail');
  assert.equal((c.get().screen as { failKind: string }).failKind, 'adminDeclined');
  c.tryAgain();
  assert.notEqual(c.get().screen.kind, 'fail', 'no flash of the old failure');
  await until(() => calls.includes('installStart'));
  await until(() => sim.install.phase === 'downloading' && c.get().screen.kind === 'downloading');
  c.stop();
});

test('controller: a shell call that rejects becomes a failure, never a frozen screen', async () => {
  const { deps } = shell({ installStart: async () => { throw new Error('no shell'); } });
  const c = createDockerController(deps, fast);
  c.start();
  await until(() => c.get().screen.kind === 'consent');
  c.install();
  await until(() => c.get().screen.kind === 'fail');
  assert.equal((c.get().screen as { detail: string }).detail, 'no shell');
  c.stop();
});

test('controller: Restart now calls the shell once and counts down; Later defers', async () => {
  const { deps, calls } = shell({ status: st('needsRestart'), install: inst({ phase: 'restartNeeded' }) });
  const c = createDockerController(deps, fast);
  c.start();
  await until(() => c.get().screen.kind === 'restart');
  c.later();
  assert.deepEqual(c.get().screen, { kind: 'restart', later: true, secondsLeft: null });
  c.restartNow();
  const s = c.get().screen as { later: boolean; secondsLeft: number };
  assert.equal(s.later, false);
  assert.ok(s.secondsLeft >= 14 && s.secondsLeft <= 15);
  await until(() => calls.includes('restartComputer'));
  c.stop();
});

// ---- cleanup: the owner's rule that polling stops on unmount ----
function fakeTimers() {
  const live = new Map<number, () => void>();
  let n = 0;
  return { live, timers: { setInterval: (fn: () => void) => { live.set(++n, fn); return n; }, clearInterval: (id: unknown) => { live.delete(id as number); } }, fire: () => [...live.values()].forEach((f) => f()) };
}

test('cleanup: stop() clears the interval and no shell call or notification follows', async () => {
  const { deps } = shell();
  let calls = 0;
  const counted = new Proxy(deps, { get: (t, k) => { const v = (t as never)[k]; return typeof v === 'function' && k !== 'now' ? (...a: unknown[]) => { calls += 1; return (v as (...x: unknown[]) => unknown)(...a); } : v; } }) as FirstRunDeps;
  const ft = fakeTimers();
  const c = createDockerController(counted, { timers: ft.timers });
  let notes = 0;
  c.subscribe(() => { notes += 1; });
  c.start();
  assert.equal(ft.live.size, 1, 'one interval while running');
  await wait(20);
  c.stop();
  assert.equal(ft.live.size, 0, 'the interval is cleared');
  await wait(20);
  const callsAtStop = calls; const notesAtStop = notes;
  ft.fire();
  c.install(); c.cancel(); c.tryAgain();
  await wait(30);
  assert.equal(calls - callsAtStop <= 3, true, 'only the explicit actions reach the shell');
  assert.equal(notes, notesAtStop, 'no notification after stop');
});

test('cleanup: a poll in flight when stop() is called does not update the view afterwards', async () => {
  let release: (s: DockerStatus) => void = () => {};
  const { deps } = shell({ dockerStatus: () => new Promise<DockerStatus>((r) => { release = r; }) });
  const ft = fakeTimers();
  const c = createDockerController(deps, { timers: ft.timers });
  let notes = 0;
  c.subscribe(() => { notes += 1; });
  c.start();
  c.stop();
  const before = notes;
  release(st('running'));
  await wait(20);
  assert.equal(notes, before);
  assert.equal(c.get().known, false);
});

test('cleanup: onDone never fires after stop()', async () => {
  const { deps, sim } = shell();
  let done = 0;
  const c = createDockerController(deps, { ...fast, onDone: () => { done += 1; } });
  c.start();
  await until(() => c.get().screen.kind === 'consent');
  c.stop();
  sim.status = st('running');
  await wait(40);
  assert.equal(done, 0);
});
