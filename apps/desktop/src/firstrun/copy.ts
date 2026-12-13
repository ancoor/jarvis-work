/** Every string of the first-run flow, in one place, so no screen invents words. Headlines never say WSL, Hyper-V, container, compose, Postgres, sidecar, migration or backend; those may appear under Details only. */
import type { FailKindName } from '../boot-progress.ts';
import type { CheckFailKind, DockerFailKind } from './types.ts';

export const WELCOME = {
  tagline: 'Your personal assistant, on your own PC.',
  chips: ['Private on this PC', 'Resumes if interrupted', 'A few minutes, once'],
  primary: 'Set up JARVIS',
  open: 'What gets set up',
  hide: 'Hide',
  lines: ['A check that your PC is ready.', 'Docker Desktop, the free helper that runs your private database.', 'Your private database on this PC.', "JARVIS's engine."],
  foot: 'Nothing leaves this PC except downloads you approve.',
} as const;

export const CHECK = {
  title: 'Checking this PC',
  lead: 'Making sure JARVIS has what it needs.',
  running: 'Checking',
  labels: { os: 'Windows', disk: 'Free space', dataFolder: 'Data folder', virtualization: 'Virtualization', port: 'Network port' },
} as const;

export const FOUND = {
  title: 'Found your JARVIS data',
  lead: 'JARVIS is already set up on this PC. Carry on with your chats and settings.',
  foundIn: 'Found in',
  safe: { head: 'Nothing is deleted', body: "Using it doesn't change or copy your data. Starting fresh leaves it untouched." },
  fresh: { head: 'Starting fresh is empty', body: 'It makes a separate new database. Your chats and settings stay in the old one.' },
  primary: 'Use my existing JARVIS data',
  quiet: 'Start fresh instead',
  foot: 'Nothing leaves this PC.',
  saveFailed: "JARVIS couldn't save your choice. Try again.",
} as const;

export const JOURNEY = ['Welcome', 'Check', 'Docker', 'Database', 'Ready'] as const;

export const DOCKER = {
  detecting: 'Looking for Docker Desktop',
  detectingLead: 'This only takes a moment.',
  starting: { title: 'Starting Docker Desktop', lead: 'Almost there. This can take a minute or two the first time.', box: 'Waiting for Docker Desktop' },
  installedNotRunning: { title: 'Starting Docker Desktop', lead: 'It is installed. JARVIS is starting it for you.' },
  consent: {
    title: 'JARVIS needs Docker Desktop',
    lead: 'Docker Desktop is the free helper that keeps your private database running on this PC.',
    primary: 'Install Docker Desktop',
    quiet: "I'll install it myself",
    free: { head: 'Free to use', body: 'Free for personal use and small business. Larger companies need a paid plan.' },
    permission: { windows: { head: 'Windows will ask for permission', body: 'Choose Yes when it asks. It happens once.' }, macos: { head: 'Your Mac will ask for your password', body: 'Enter it when it asks. It happens once.' } },
    restart: { head: 'You may need to restart', body: 'JARVIS carries on where you left off.' },
  },
  downloading: { title: 'Downloading Docker Desktop', box: 'Docker Desktop installer', foot: 'You can leave this window open. If your connection drops, the download continues from where it stopped.' },
  installing: {
    title: 'Installing Docker Desktop',
    box: 'Docker Desktop installer',
    meta: 'This usually takes a few minutes.',
    notice: { windows: { head: 'Windows will ask for permission', body: 'Choose Yes in the window that appears. It may sit behind this one.' }, macos: { head: 'Your Mac will ask for your password', body: 'Enter it in the window that appears.' } },
  },
  restart: {
    title: 'Restart your PC to finish',
    lead: 'Docker Desktop is installed. Windows needs a restart before it can start. JARVIS picks up where you left off when you sign back in.',
    leadMac: 'Docker Desktop is installed. Your Mac needs a restart before it can start. JARVIS picks up where you left off when you open it again.',
    primary: 'Restart now',
    quiet: 'Later',
    foot: 'Save your work first. Your PC restarts 15 seconds after you click.',
    deferred: { title: "Restart when you're ready", lead: 'Open JARVIS again after your next restart and setup continues here.', quiet: 'Close JARVIS' },
  },
  selfInstall: {
    title: 'Install Docker Desktop, then come back',
    lead: "We opened the Docker download page. When it's installed and running, JARVIS will notice and carry on.",
    primary: 'Open the download page again',
    quiet: 'Use the automatic install instead',
  },
  steps: ['Download', 'Install', 'Start'],
  stepsLabel: 'Docker setup steps',
  /** "About 4 GB" is not repeated here: sizes are shown only when the shell knows them. */
  sizeUnknown: 'A large download. Nothing leaves this PC except that download.',
  sizeKnown: (size: string) => `About ${size} download. Nothing leaves this PC except that download.`,
} as const;

export const DATABASE = {
  title: 'Setting up your private database',
  titleAdopted: 'Opening your private database',
  adopted: 'Picking up your JARVIS data.',
  resumed: 'Picking up where we left off.',
  box: { checking: 'Checking that Docker is ready', docker: 'Checking that Docker is ready', database: 'Starting your private database', engine: "Starting JARVIS's engine", ready: 'Ready' },
  rows: { docker: 'Docker', database: 'Private database', engine: "JARVIS's engine" },
  slow: (clock: string) => `This is taking longer than usual. Still working (${clock}).`,
  ready: 'Ready',
} as const;

export type FailAction = 'startFresh' | 'retry' | 'checkAgain' | 'selfInstall' | 'restartNow' | 'closeApp' | 'openPage';
export const ACTION_LABEL: Record<FailAction, string> = {
  startFresh: 'Start fresh instead',
  retry: 'Try again',
  checkAgain: 'Check again',
  selfInstall: "I'll install it myself",
  restartNow: 'Restart now',
  closeApp: 'Close JARVIS',
  openPage: 'Open the download page',
};

export interface FailCopy { title: string; cause: string; todo: string; primary: FailAction; quiet?: FailAction; steps?: readonly string[] }

/** Plain steps for turning virtualization on; shown under Details only. */
export const VIRTUALIZATION_STEPS = [
  "Restart your PC and open its startup settings (BIOS or UEFI). Most PCs show a key to press as they start, often F2, Del or Esc.",
  'Find a setting called Virtualization, Intel VT-x, AMD-V or SVM Mode and turn it on.',
  'Save and exit, then let Windows start again.',
] as const;

const TRY_OR_SELF = { primary: 'retry', quiet: 'selfInstall' } as const;

export const DOCKER_FAIL: Record<DockerFailKind, FailCopy> = {
  downloadFailed: { title: "Couldn't download Docker Desktop", cause: 'The download stopped before it finished.', todo: "Check your internet connection and try again. What's already downloaded is kept.", ...TRY_OR_SELF },
  diskFull: { title: 'Not enough space to install', cause: 'Docker Desktop needs about 4 GB and this drive is full.', todo: 'Free up some space, then try again.', ...TRY_OR_SELF },
  adminDeclined: { title: "Docker Desktop wasn't installed", cause: "Windows didn't get permission to install it.", todo: 'Try again and choose Yes when Windows asks.', ...TRY_OR_SELF },
  virtualizationOff: { title: "Your PC's virtualization is turned off", cause: "Docker Desktop needs a setting in your PC's firmware (BIOS) that is turned off.", todo: "Turn on virtualization in your PC's startup settings, then try again. The steps are under Details.", primary: 'retry', steps: VIRTUALIZATION_STEPS },
  windowsTooOld: { title: 'This version of Windows is too old', cause: 'Docker Desktop needs a newer Windows 10 or 11 update.', todo: 'Run Windows Update, then try again.', ...TRY_OR_SELF },
  installerFailed: { title: "Docker Desktop didn't finish installing", cause: 'The installer stopped with an error.', todo: 'Try again. If it keeps happening, install it yourself and JARVIS will carry on.', ...TRY_OR_SELF },
  unsupportedMac: { title: "This Mac isn't supported yet", cause: "JARVIS can't set up Docker Desktop on this Mac.", todo: 'Install Docker Desktop yourself and JARVIS will carry on.', primary: 'openPage' },
  restartDeclined: { title: "Your PC didn't restart", cause: "Windows didn't allow the restart.", todo: 'Restart your PC yourself. JARVIS picks up where you left off when you sign back in.', primary: 'restartNow', quiet: 'closeApp' },
};

/** `found` is the free space the check measured, when it could be read. */
export function checkFail(kind: CheckFailKind, v: { value?: string | undefined } = {}): FailCopy {
  switch (kind) {
    case 'diskLow': {
      const found = v.value?.match(/[\d.]+\s?GB/i)?.[0];
      return { title: 'Not enough free space', cause: found ? `JARVIS needs about 4 GB and found ${found}.` : 'JARVIS needs about 4 GB of free space.', todo: 'Free up some space, then check again.', primary: 'checkAgain' };
    }
    case 'dataFolderBlocked':
      return { title: "JARVIS can't save files", cause: v.value ? `It can't write to its data folder: ${v.value}.` : "It can't write to its data folder.", todo: 'Allow access to that folder, then try again.', primary: 'checkAgain' };
    case 'virtualizationOff':
      return { ...DOCKER_FAIL.virtualizationOff, primary: 'checkAgain' };
    case 'osTooOld':
      return { title: 'This version of Windows is too old', cause: 'JARVIS needs Windows 10 (version 21H2) or newer.', todo: 'Update Windows, then open JARVIS again.', primary: 'closeApp' };
    case 'portBusy':
      return { title: 'Another program is in the way', cause: 'Another program is using the ports JARVIS needs.', todo: 'Close it or restart your PC, then check again.', primary: 'checkAgain' };
  }
}

const BOOT: Record<string, { title: string; cause: string; todo: string }> = {
  dockerTimeout: { title: "Docker Desktop didn't start", cause: "It hadn't finished starting after 3 minutes.", todo: 'Open Docker Desktop to see what it says, then try again.' },
  composeFailed: { title: "The database didn't start", cause: "Docker is running, but the database wouldn't come up.", todo: 'Try again. If it keeps happening, restart Docker Desktop.' },
  databaseTimeout: { title: "The database didn't start", cause: "Docker is running, but the database wouldn't come up.", todo: 'Try again. If it keeps happening, restart Docker Desktop.' },
  engineSpawn: { title: "JARVIS's engine didn't start", cause: 'The engine stopped unexpectedly.', todo: 'Try again.' },
  engineExited: { title: "JARVIS's engine didn't start", cause: 'The engine stopped unexpectedly.', todo: 'Try again.' },
};
/** The one boot failure whose primary is not Try again: a login that stopped working will not fix itself on a retry. */
const DATA_LOGIN_FAILED: FailCopy = { title: "Couldn't open your JARVIS data", cause: 'The saved sign-in for that database no longer works.', todo: 'Start fresh to carry on with a new database. Your old data is not deleted.', primary: 'startFresh', quiet: 'retry' };
const BOOT_FALLBACK = { title: 'Something went wrong', cause: "JARVIS couldn't finish starting.", todo: 'Try again. If it keeps happening, copy the details and send them to support.' };

export function bootFail(kind: FailKindName | string): FailCopy {
  if (kind === 'dataLoginFailed') return DATA_LOGIN_FAILED;
  const c = Object.hasOwn(BOOT, kind) ? BOOT[kind]! : BOOT_FALLBACK;
  return { ...c, primary: 'retry' };
}


/** What the failure's Details shows when the shell gave nothing. */
export const NO_DETAIL = 'No further details were reported.';
