/** Everything the first-run flow asks of the outside world, so tests and the design preview can stand in for the Tauri shell. */
import { invoke } from '@tauri-apps/api/core';
import type { DataChoice, DockerStatus, ExistingData, FirstRunStatus, InstallStatus, StepName, SystemCheck } from './types.ts';

export interface FirstRunDeps {
  status(): Promise<FirstRunStatus>;
  setStep(step: Exclude<StepName, 'welcome' | 'done'>): Promise<void>;
  complete(): Promise<void>;
  systemCheck(): Promise<SystemCheck>;
  existingData(): Promise<ExistingData>;
  chooseData(choice: DataChoice): Promise<void>;
  dockerStatus(): Promise<DockerStatus>;
  installStart(): Promise<void>;
  installCancel(): Promise<void>;
  installStatus(): Promise<InstallStatus>;
  openDownloadPage(): Promise<void>;
  dockerStart(): Promise<void>;
  restartComputer(): Promise<void>;
  closeApp(): Promise<void>;
  copyText(text: string): Promise<void>;
  now(): number;
}

export const realDeps: FirstRunDeps = {
  status: () => invoke<FirstRunStatus>('first_run_status'),
  setStep: (step) => invoke<void>('first_run_set_step', { step }),
  complete: () => invoke<void>('first_run_complete'),
  systemCheck: () => invoke<SystemCheck>('system_check'),
  existingData: () => invoke<ExistingData>('existing_data'),
  chooseData: (choice) => invoke<void>('first_run_choose_data', { choice }),
  dockerStatus: () => invoke<DockerStatus>('docker_status'),
  installStart: () => invoke<void>('docker_install_start'),
  installCancel: () => invoke<void>('docker_install_cancel'),
  installStatus: () => invoke<InstallStatus>('docker_install_status'),
  openDownloadPage: () => invoke<void>('docker_open_download_page'),
  dockerStart: () => invoke<void>('docker_start'),
  restartComputer: () => invoke<void>('restart_computer'),
  // The shell hides a closed window to the tray; this ends the window the same way the close button does.
  closeApp: async () => { await invoke<void>('quit_app'); },
  copyText: (text) => navigator.clipboard.writeText(text),
  now: () => Date.now(),
};

/** Whether the shell wants the first-run flow. A shell that cannot answer (an older build) means no. */
export async function needsFirstRun(deps: Pick<FirstRunDeps, 'status'>): Promise<FirstRunStatus | null> {
  try { const s = await deps.status(); return s.needed ? s : null; } catch { return null; }
}
