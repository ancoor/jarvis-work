/** Design preview of the first-run flow: the real components driven by a fake shell. Never part of the shipped app.
 *  ?screen=firstrun&step=found|found-failed|db-adopted|welcome|check|check-running|docker-detecting|docker-consent|docker-downloading|docker-installing|docker-restart|docker-restart-later|docker-waiting|docker-selfinstall|db|db-slow|db-resumed|ready|fail-<kind>
 *  Every call the flow makes on the shell is recorded in window.__frCalls. */
import { useState } from 'react';
import type { Api } from '../api.ts';
import type { BootDeps, BootStatus } from '../boot.ts';
import { FirstRun } from './FirstRun.tsx';
import type { FirstRunDeps } from './deps.ts';
import type { DockerLocal } from './docker.ts';
import type { FlowStep } from './flow.ts';
import { CHECK_FAIL_KINDS, DOCKER_FAIL_KINDS, type CheckFailKind, type DataChoice, type ExistingData, type CheckRow, type DockerState, type DockerStatus, type InstallStatus } from './types.ts';

declare global { interface Window { __frCalls?: string[]; __frCopied?: string; __bootRetries?: number } }
window.__frCalls = [];

const MB = 1_000_000;
const never = <T,>() => new Promise<T>(() => {});
const fakeApi = { health: async () => ({ ok: true, version: 'preview', setup: true }) } as unknown as Api;
const neverConnect = (signal: AbortSignal) => new Promise<Api>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

const BOOT_KINDS = ['dataLoginFailed', 'dockerMissing', 'dockerTimeout', 'composeFailed', 'databaseTimeout', 'noRepoRoot', 'engineSpawn', 'engineExited', 'internal'] as const;

const okRows = (): CheckRow[] => [
  { id: 'os', label: 'Operating system', state: 'ok', value: 'Windows (build 26100)', failKind: null },
  { id: 'disk', label: 'Free disk space', state: 'ok', value: '48.0 GB free', failKind: null },
  { id: 'dataFolder', label: 'Data folder', state: 'ok', value: 'writable', failKind: null },
  { id: 'virtualization', label: 'Virtualization', state: 'ok', value: 'on', failKind: null },
  { id: 'port', label: 'Database port', state: 'ok', value: '5433 free', failKind: null },
];
const FAIL_ROW: Record<CheckFailKind, Partial<CheckRow> & { id: CheckRow['id'] }> = {
  diskLow: { id: 'disk', value: '1.2 GB free' },
  dataFolderBlocked: { id: 'dataFolder', value: 'C:\\Users\\you\\AppData\\Local\\ai.jarvis.desktop' },
  virtualizationOff: { id: 'virtualization', value: 'off' },
  osTooOld: { id: 'os', value: 'Windows (build 17763)' },
  portBusy: { id: 'port', value: '5433 in use by another program' },
};
const failRows = (kind: CheckFailKind): CheckRow[] => okRows().map((r) => (r.id === FAIL_ROW[kind].id ? { ...r, ...FAIL_ROW[kind], state: 'failed', failKind: kind } : r));

const idle = (): InstallStatus => ({ phase: 'idle', receivedBytes: 0, totalBytes: null, etaS: null, failKind: null, detail: null });
const downloading = (): InstallStatus => ({ phase: 'downloading', receivedBytes: 228 * MB, totalBytes: 600 * MB, etaS: 118, failKind: null, detail: null });

interface Scenario {
  step: FlowStep;
  resumed?: boolean;
  hold?: boolean;
  check?: CheckRow[] | 'never';
  docker?: DockerState | 'never';
  install?: InstallStatus;
  dockerInitial?: Partial<DockerLocal>;
  data?: DataChoice | null;
  existing?: ExistingData;
  boot?: 'database' | 'slow' | 'ready' | { fail: string };
}

function scenarioFor(step: string): Scenario {
  const failKey = step.startsWith('fail-') ? step.slice(5) : null;
  if (failKey) {
    if ((DOCKER_FAIL_KINDS as readonly string[]).includes(failKey)) return { step: 'docker', docker: 'missing', install: { ...idle(), phase: 'failed', failKind: failKey as InstallStatus['failKind'], detail: failKey === 'adminDeclined' ? 'exit code 1223: The operation was canceled by the user.' : `${failKey}: preview detail line` } };
    const checkKey = failKey.replace(/^check-/, '');
    if ((CHECK_FAIL_KINDS as readonly string[]).includes(checkKey)) return { step: 'check', check: failRows(checkKey as CheckFailKind) };
    if ((BOOT_KINDS as readonly string[]).includes(failKey)) return { step: 'database', boot: { fail: failKey } };
  }
  switch (step) {
    case 'check': return { step: 'check', check: okRows() };
    case 'check-running': return { step: 'check', check: 'never' };
    case 'docker-detecting': return { step: 'docker', docker: 'never' };
    case 'docker-consent': return { step: 'docker', docker: 'missing' };
    case 'docker-downloading': return { step: 'docker', docker: 'missing', install: downloading() };
    case 'docker-installing': return { step: 'docker', docker: 'missing', install: { ...idle(), phase: 'installing' } };
    case 'docker-restart': return { step: 'docker', docker: 'needsRestart', install: { ...idle(), phase: 'restartNeeded' } };
    case 'docker-restart-later': return { step: 'docker', docker: 'needsRestart', install: { ...idle(), phase: 'restartNeeded' }, dockerInitial: { restartLater: true } };
    case 'docker-waiting': return { step: 'docker', docker: 'installedNotRunning', install: { ...idle(), phase: 'waiting' } };
    case 'docker-selfinstall': return { step: 'docker', docker: 'missing', dockerInitial: { selfInstall: true } };
    case 'found': return { step: 'found', existing: { kind: 'sourceSetup', sourcePath: String.raw`D:\Coding\jarvis`, port: 5433, running: false } };
    case 'found-long-path': return { step: 'found', existing: { kind: 'sourceSetup', sourcePath: `D:\\Coding\\${'a-very-long-folder-name\\'.repeat(5)}jarvis`, port: 5433, running: false } };
    case 'found-failed': return { step: 'database', data: 'adopt', boot: { fail: 'dataLoginFailed' } };
    case 'db-adopted': return { step: 'database', data: 'adopt', boot: 'database' };
    case 'db': return { step: 'database', boot: 'database' };
    case 'db-slow': return { step: 'database', boot: 'slow' };
    case 'db-resumed': return { step: 'database', boot: 'database', resumed: true };
    case 'ready': return { step: 'database', boot: 'ready' };
    default: return { step: 'welcome' };
  }
}

function makeDeps(sc: Scenario): { deps: FirstRunDeps; bootDeps: BootDeps } {
  const calls = window.__frCalls!;
  const log = (c: string) => { calls.push(c); };
  const sim = { docker: sc.docker ?? 'running', install: sc.install ?? idle(), retried: false, data: sc.data ?? null };
  const dockerStatus = (): DockerStatus => ({ state: sim.docker === 'never' ? 'missing' : sim.docker, platform: 'windows', arch: 'x64' });
  const deps: FirstRunDeps = {
    status: async () => ({ needed: true, step: 'welcome', resumed: false, dockerRestartPending: false, data: sim.data }),
    existingData: async () => sc.existing ?? { kind: 'none', sourcePath: null, port: null, running: false },
    chooseData: async (c) => { log(`chooseData:${c}`); sim.data = c; },
    setStep: async (s) => { log(`setStep:${s}`); },
    complete: async () => { log('complete'); },
    systemCheck: () => (sc.check === 'never' ? never() : Promise.resolve({ rows: sc.check ?? okRows() })),
    dockerStatus: () => (sim.docker === 'never' ? never() : Promise.resolve(dockerStatus())),
    installStart: async () => { log('installStart'); sim.install = downloading(); },
    installCancel: async () => { log('installCancel'); sim.install = idle(); },
    installStatus: async () => sim.install,
    openDownloadPage: async () => { log('openDownloadPage'); },
    dockerStart: async () => { log('dockerStart'); sim.install = { ...idle(), phase: 'waiting' }; },
    restartComputer: async () => { log('restartComputer'); },
    closeApp: async () => { log('closeApp'); },
    copyText: async (t) => { log('copyText'); window.__frCopied = t; },
    now: () => Date.now(),
  };
  const t0 = Date.now();
  const st = (stage: BootStatus['stage'], ms: number, failed: BootStatus['failed'] = null): BootStatus => ({ stage, stageElapsedMs: ms, running: !failed, failed });
  // The first call is the flow starting the boot; every later one is a Try again.
  let retryCalls = 0;
  const base = { retry: async () => { retryCalls += 1; if (retryCalls === 1) return; window.__bootRetries = (window.__bootRetries ?? 0) + 1; sim.retried = true; }, connect: neverConnect, now: () => t0 };
  const boot = sc.boot ?? 'database';
  const bootDeps: BootDeps = typeof boot === 'object'
    ? { ...base, status: async () => (sim.retried ? st('database', 0) : Date.now() - t0 < 300 ? st('database', 4_000) : st('database', 4_000, { stage: 'database', kind: boot.fail as never, detail: 'preview: the raw message from the shell' })) }
    : boot === 'ready' ? { ...base, status: async () => st('engine', 1_000), connect: async () => fakeApi }
    : { ...base, status: async () => st('database', boot === 'slow' ? 20_000 : 3_000) };
  return { deps, bootDeps };
}

export function FirstRunPreview({ step }: { step: string }) {
  const [{ sc, deps, bootDeps }] = useState(() => { const sc = scenarioFor(step); return { sc, ...makeDeps(sc) }; });
  return (
    <FirstRun deps={deps} bootDeps={bootDeps} initialStep={sc.step} resumed={sc.resumed ?? false} initialData={sc.data ?? null} {...(sc.existing ? { initialExisting: sc.existing } : {})} hold onReady={() => {}} {...(sc.dockerInitial ? { dockerInitial: sc.dockerInitial } : {})} />
  );
}
