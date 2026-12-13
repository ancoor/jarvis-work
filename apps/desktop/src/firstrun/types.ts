/** The JSON the Tauri shell returns for the first-run commands (apps/desktop/src-tauri/src/{first_run,docker_setup,syscheck}.rs). The UI never parses `detail`. */

export type StepName = 'welcome' | 'check' | 'docker' | 'database' | 'done';

export type DataChoice = 'adopt' | 'fresh';
/** `data` is the user's answer to "Found your JARVIS data", or null when none was asked or given yet. */
export interface FirstRunStatus { needed: boolean; step: StepName; resumed: boolean; dockerRestartPending: boolean; data?: DataChoice | null }

export type ExistingDataKind = 'none' | 'previousInstall' | 'sourceSetup';
export interface ExistingData { kind: ExistingDataKind; sourcePath: string | null; port: number | null; running: boolean }

export type DockerState = 'missing' | 'installedNotRunning' | 'running' | 'needsRestart';
export type PlatformName = 'windows' | 'macos' | 'other';
export interface DockerStatus { state: DockerState; platform: PlatformName; arch: 'x64' | 'arm64' }

export type InstallPhase = 'idle' | 'downloading' | 'installing' | 'restartNeeded' | 'waiting' | 'done' | 'failed';
export const DOCKER_FAIL_KINDS = ['downloadFailed', 'diskFull', 'adminDeclined', 'virtualizationOff', 'windowsTooOld', 'installerFailed', 'unsupportedMac', 'restartDeclined'] as const;
export type DockerFailKind = (typeof DOCKER_FAIL_KINDS)[number];
export interface InstallStatus {
  phase: InstallPhase;
  receivedBytes: number;
  totalBytes: number | null;
  etaS: number | null;
  failKind: DockerFailKind | null;
  detail: string | null;
}

export const CHECK_FAIL_KINDS = ['diskLow', 'dataFolderBlocked', 'virtualizationOff', 'osTooOld', 'portBusy'] as const;
export type CheckFailKind = (typeof CHECK_FAIL_KINDS)[number];
export type CheckRowId = 'os' | 'disk' | 'dataFolder' | 'virtualization' | 'port';
export interface CheckRow { id: CheckRowId; label: string; state: 'ok' | 'failed'; value: string; failKind: CheckFailKind | null }
export interface SystemCheck { rows: CheckRow[] }
