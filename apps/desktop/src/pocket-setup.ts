/**
 * View model for the "Speaking voice" section (the optional Pocket voice). Pure: status JSON + the saved voice choice + what the owner has clicked
 * go in, what the section shows comes out (steps, the one primary button, notices). Tested apart from the UI, one test per row of the state table.
 */
import type { PocketModelId } from '@jarvis/voice';
import { formatBytes, formatDone, type ProgressStatus, type ProgressValue } from './progress.ts';
import type { EngineId, PocketModelInfo, PocketState, PocketStatus, PocketTask, TtsProfile, TtsSampleMessage } from './pocket-status.ts';

export const CREDIT = 'Pocket voice by Kyutai, licensed CC BY 4.0. Voices: VCTK corpus (University of Edinburgh, CC BY 4.0) and public-domain (CC0) recordings.';
export const SETUP_COMMAND = 'scripts/setup.ps1 -Voice -Pocket';
/** The small tool the add-on is installed with. */
export const UV_COMMAND = 'winget install --id=astral-sh.uv -e';
export const BLOCKER_FALLBACK = "This copy of JARVIS can't add Pocket by itself. Run this command once, then reopen JARVIS.";
export const UV_MESSAGE = 'One more free tool is needed first. Install it, then try again.';
/** About how much the add-on (the voice engine and its libraries) takes to download. */
export const ADDON_MB = 700;
/** Free memory the rest of JARVIS (listening, the language model) needs on top of the voice. */
export const HEADROOM_MB = 2048;

/** The only voices ever offered: 10 under CC BY 4.0 and 2 CC0. Anything else the sidecar lists is dropped (alba, cosette, jean and others are not cleared for use). */
export const VOICES = ['anna', 'azelma', 'charles', 'eponine', 'eve', 'fantine', 'george', 'jane', 'javert', 'marius', 'mary', 'michael'] as const;

interface ModelCopy { id: PocketModelId; name: string; note: string; diskMb: number; ramMb: number }
export const MODELS: readonly ModelCopy[] = [
  { id: 'english', name: 'Standard', note: 'Most natural. Starts speaking in about 0.1 seconds.', diskMb: 219, ramMb: 1100 },
  { id: 'english_7m_2026-10', name: 'Medium', note: 'Faster, a little less natural.', diskMb: 66, ramMb: 600 },
  { id: 'english_2m_2026-10', name: 'Small', note: 'Fastest, simplest sound.', diskMb: 47, ramMb: 500 },
];

/** A model id from the sidecar, or the default when it is one this build does not know. */
export const asModelId = (id: string | null | undefined): PocketModelId => MODELS.find((m) => m.id === id)?.id ?? 'english';

/** Sizes never break between the number and the unit. */
export const nb = (t: string): string => t.replace(/(\d) (MB|GB)\b/g, '$1 $2');
export const voiceName = (id: string): string => (id ? id.charAt(0).toUpperCase() + id.slice(1) : '');
const gb = (mb: number) => `${Math.round(mb / 100) / 10} GB`;
/** "about 920 MB" / "about 1.1 GB": rounded, never pretending to be exact. */
export function approxSize(mb: number): string {
  const r = Math.round(mb / 10) * 10;
  return r >= 1000 ? gb(r) : `${r} MB`;
}

export interface PocketUi {
  /** The card the owner has opened; null = follow the saved engine. */
  selected: EngineId | null;
  pickedModel: string | null;
  pickedVoice: string | null;
  confirmRemove: boolean;
  changeModel: boolean;
  /** Pocket is live and the owner opened the voices to change one. */
  changeVoice: boolean;
  /** The fallback notice was dealt with (shown once per session). */
  fallbackDismissed: boolean;
  /** The owner stopped a task: remember what was done so the box can offer Resume. */
  cancelled: { kind: string; doneBytes: number; totalBytes: number } | null;
  freedMb: number | null;
  copied: boolean;
}
export const freshUi = (): PocketUi => ({ selected: null, pickedModel: null, pickedVoice: null, confirmRemove: false, changeModel: false, changeVoice: false, fallbackDismissed: false, cancelled: null, freedMb: null, copied: false });

export interface SampleState { voice: string | null; status: 'idle' | TtsSampleMessage['status']; message?: string | undefined }

export type ActionId = 'install' | 'download' | 'use-pocket' | 'use-piper' | 'keep-piper' | 'try-pocket' | 'change-model' | 'keep-model' | 'change-voice' | 'keep-voice' | 'setup-pocket' | 'copy-command' | 'cancel' | 'retry';
export interface Action { id: ActionId; label: string }

export interface ModelOption { id: string; name: string; note: string; diskText: string; ramText: string; recommended: boolean; checked: boolean }
export interface VoiceChip { id: string; name: string; selected: boolean; playing: boolean; preparing: boolean }
export interface TaskBox {
  label: string; status: ProgressStatus; value: ProgressValue; detail?: string | undefined; etaS?: number | null | undefined; error?: string | undefined;
  retry?: Action | undefined; retryPrimary: boolean; cancelledText?: string | undefined; canCancel: boolean;
  /** A command the owner can copy to fix the cause, shown under the box. */
  command?: { text: string; label: string } | undefined;
}

export type Body =
  | { kind: 'install'; text: string; canInstall: boolean; command: string | null }
  | { kind: 'task'; box: TaskBox }
  | { kind: 'models'; options: ModelOption[]; warning: string | null }
  | { kind: 'voices'; voices: VoiceChip[]; hint: string; warning: string | null; sampleError: string | null };

export interface Step { id: 1 | 2 | 3; title: string; status: 'done' | 'now' | 'next'; /** "Next" for the step after this one, "Later" for the one after that. */ stateWord: string; summary: string | null }
export interface Notice { tone: 'info' | 'warn'; text: string; details?: string | undefined; actions: { action: Action; primary: boolean }[] }
export interface Card { id: EngineId; title: string; blurb: string; chip: { text: string; tone: 'ok' | 'info' | 'muted' | 'warn' }; /** The card that is open. */ checked: boolean; /** The engine JARVIS is speaking with right now (the only accent). */ inUse: boolean }

export interface PocketView {
  summary: string;
  cards: Card[];
  notice: Notice | null;
  flow: null | { steps: Step[]; body: Body | null; primary: Action | null; secondary: Action[]; warning: string | null };
  /** What Piper shows when its card is open. */
  piper: { text: string; action: Action | null };
  footer: { credit: string; canRemove: boolean; confirmRemove: boolean; freedText: string | null };
}

export function recommendedModel(models: readonly { id: string; ramMb: number }[], availableMb: number | null): string {
  const bySize = [...models].sort((a, b) => b.ramMb - a.ramMb);
  if (availableMb == null) return bySize[0]?.id ?? 'english';
  const fit = bySize.find((m) => m.ramMb + HEADROOM_MB <= availableMb);
  return (fit ?? bySize[bySize.length - 1])?.id ?? 'english';
}

function modelList(status: PocketStatus | null): { copy: ModelCopy; fits: boolean }[] {
  const listed = new Map((status?.models ?? []).map((m) => [m.id, m] as const));
  const avail = status?.memory?.availableMb ?? null;
  return MODELS.filter((m) => listed.size === 0 || listed.has(m.id)).map((c) => {
    const l: PocketModelInfo | undefined = listed.get(c.id);
    const ram = l?.ramMb ?? c.ramMb;
    const fits = l?.fitsMemory ?? (avail == null ? true : ram + HEADROOM_MB <= avail);
    return { copy: { ...c, ramMb: ram, diskMb: l?.diskMb ?? c.diskMb }, fits };
  });
}

/** The memory warning for one model, or null when it fits. It speaks about that model only, and names a lighter one when there is one. */
function memoryWarning(status: PocketStatus | null, modelId: string): string | null {
  const avail = status?.memory?.availableMb;
  if (avail == null) return null;
  const list = modelList(status);
  const m = list.find((x) => x.copy.id === modelId);
  if (!m || m.fits) return null;
  const lighter = list.filter((x) => x.copy.ramMb < m.copy.ramMb).sort((a, b) => b.copy.ramMb - a.copy.ramMb)[0];
  const free = `Your computer has about ${gb(avail)} of free memory right now.`;
  if (!lighter) return nb(`${free} ${m.copy.name} is the lightest voice (about ${gb(m.copy.ramMb)} while it speaks), but it can still slow other things down.`);
  return nb(`${free} This voice needs about ${gb(m.copy.ramMb)} while it speaks, which can slow other things down. ${lighter.copy.name} needs only ${gb(lighter.copy.ramMb)}.`);
}

/** Task to the progress box: a real percent, a guess, or no percent. */
export function taskBox(task: PocketTask): TaskBox {
  const verify = /verif|check/i.test(task.phase);
  const install = task.kind === 'install';
  const remove = task.kind === 'remove';
  const failed = task.status === 'error';
  const label = remove ? (failed ? "Couldn't remove Pocket" : 'Removing Pocket') : verify ? (failed ? "Couldn't check the voice" : 'Checking the voice…') : install ? (failed ? "Couldn't install the add-on" : 'Installing the add-on') : (failed ? "Couldn't download the voice" : 'Downloading the voice');
  // A guess under 10 percent is not worth showing as a number.
  const value: ProgressValue = task.percent == null || (task.estimated && task.percent < 10) ? { kind: 'unknown', elapsedS: task.elapsedS } : task.estimated ? { kind: 'estimate', percent: task.percent } : { kind: 'percent', percent: task.percent };
  const hasBytes = !install && !verify && !remove && task.totalBytes > 0;
  const phase = install ? ({ resolving: 'Finding the packages', downloading: 'Downloading packages', installing: 'Installing' } as Record<string, string>)[task.phase] : undefined;
  const detail = hasBytes ? formatDone(task.doneBytes, task.totalBytes) : phase;
  const resumeable = !install && !verify && !remove && task.doneBytes > 0;
  const retry: Action = { id: 'retry', label: resumeable ? `Resume (${formatDone(task.doneBytes, task.totalBytes)} done)` : 'Try again' };
  const base = { label, value, detail, etaS: task.etaS, retryPrimary: true };
  if (task.status === 'error') {
    // The add-on is installed with a small tool (uv). When it is missing, say so in plain words and offer the command; trying again cannot fix that, so it is not the main button.
    const noUv = /\buv\b/i.test(task.error ?? '');
    return { ...base, status: 'error', error: noUv ? UV_MESSAGE : task.error ?? 'That stopped with a problem. Try again.', retry, retryPrimary: !noUv, canCancel: false, ...(noUv ? { command: { text: UV_COMMAND, label: 'Copy command' } } : {}) };
  }
  if (task.status === 'cancelled') return { ...base, status: 'cancelled', retry, cancelledText: install ? 'Cancelled. Nothing was installed.' : "Cancelled. What's already downloaded is kept.", canCancel: false };
  return { ...base, status: 'running', canCancel: task.cancellable && !remove };
}

function voiceChips(status: PocketStatus | null, selected: string | null, sample: SampleState): VoiceChip[] {
  const listed = status?.voices.length ? new Set(status.voices.map((v) => v.id)) : null;
  return VOICES.filter((v) => !listed || listed.has(v)).map((id) => ({
    id, name: voiceName(id), selected: id === selected,
    playing: sample.voice === id && sample.status === 'playing',
    preparing: sample.voice === id && sample.status === 'preparing',
  }));
}

export interface PocketInput { status: PocketStatus | null; tts: TtsProfile; sample: SampleState; ui: PocketUi }

export function pocketView({ status, tts, sample, ui }: PocketInput): PocketView {
  const state: PocketState = status?.state ?? 'not_installed';
  const taskRunning = status?.task?.status === 'running';
  const engineMode: 'piper' | 'active' | 'pending' | 'fallback' =
    tts.engine !== 'pocket' ? 'piper' : tts.active === 'pocket' ? 'active' : tts.pending ? 'pending' : tts.fallback && !ui.fallbackDismissed ? 'fallback' : 'pending';
  const selectedCard: EngineId = taskRunning ? 'pocket' : (ui.selected ?? (tts.engine === 'pocket' ? 'pocket' : 'piper'));

  // One recommended model drives the badge, the pre-selection, the button label and the warning.
  const models = modelList(status);
  const recommended = status?.models.filter((m) => m.recommended).length === 1 ? status.models.find((m) => m.recommended)!.id : recommendedModel(models.map((m) => ({ id: m.copy.id, ramMb: m.copy.ramMb })), status?.memory?.availableMb ?? null);
  const downloaded = status?.downloadedModel ?? null;
  const installed = state !== 'not_installed' && state !== 'installing';
  const haveModel = state === 'ready' || state === 'active';
  const pickedModel = ui.pickedModel && models.some((m) => m.copy.id === ui.pickedModel) ? ui.pickedModel : (haveModel ? (downloaded ?? recommended) : recommended);
  const modelCopy = (id: string | null) => MODELS.find((m) => m.id === id);
  const pickedCopy = modelCopy(pickedModel) ?? MODELS[0]!;

  // What Pocket costs to get, from what is already here.
  const sizeLine = nb(haveModel ? `Installed, using about ${approxSize(status?.diskUsedMb ?? 0)}.`
    : installed ? `Needs the ${pickedCopy.name} voice model: ${pickedCopy.diskMb} MB.`
    : `Needs about ${approxSize(ADDON_MB + pickedCopy.diskMb)}: the add-on (about ${ADDON_MB} MB) and the ${pickedCopy.name} voice model (${pickedCopy.diskMb} MB).`);

  const pocketChip: Card['chip'] =
    engineMode === 'active' ? { text: 'In use', tone: 'ok' }
    : engineMode === 'fallback' ? { text: 'Needs attention', tone: 'warn' }
    : engineMode === 'pending' ? { text: 'Next reply', tone: 'info' }
    : haveModel ? { text: 'Ready', tone: 'info' }
    : taskRunning || state === 'installing' || state === 'downloading' ? { text: 'Setting up', tone: 'info' }
    : { text: 'Not set up', tone: 'muted' };
  const piperInUse = tts.active !== 'pocket';
  const cards: Card[] = [
    { id: 'piper', title: 'Piper', blurb: 'Built in. Fast and always works.', chip: piperInUse ? { text: 'In use', tone: 'ok' } : { text: 'Default', tone: 'muted' }, checked: selectedCard === 'piper', inUse: piperInUse },
    { id: 'pocket', title: 'Pocket', blurb: `A more natural voice. Optional. ${sizeLine}`, chip: pocketChip, checked: selectedCard === 'pocket', inUse: !piperInUse },
  ];
  const summary = engineMode === 'active' ? `Pocket, ${voiceName(tts.voice)}` : engineMode === 'pending' ? 'Switching to Pocket' : 'Piper, built in';

  // Notices: the fallback (once per session), and what remove did.
  let notice: Notice | null = null;
  if (engineMode === 'fallback' && tts.fallback) {
    notice = { tone: 'warn', text: 'The Pocket voice had a problem, so JARVIS switched to Piper for now.', details: tts.fallback.reason, actions: [{ action: { id: 'try-pocket', label: 'Try Pocket again' }, primary: true }, { action: { id: 'keep-piper', label: 'Keep Piper' }, primary: false }] };
  } else if (state === 'not_installed' && status?.task?.kind === 'remove' && status.task.status === 'done') {
    notice = { tone: 'info', text: status.task.freedBytes != null ? `Pocket removed. Freed ${formatBytes(status.task.freedBytes)}.` : 'Pocket removed.', actions: [{ action: { id: 'setup-pocket', label: 'Set up Pocket' }, primary: true }] };
  } else if (ui.freedMb != null && state === 'not_installed') {
    notice = { tone: 'info', text: `Pocket removed. Freed ${formatBytes(ui.freedMb * 1_000_000)}.`, actions: [{ action: { id: 'setup-pocket', label: 'Set up Pocket' }, primary: true }] };
  }
  if (notice && notice.actions.length && selectedCard === 'pocket' && state === 'not_installed') notice = { ...notice, actions: [] }; // the install step is already open: one way forward

  const footer: PocketView['footer'] = {
    credit: CREDIT,
    // Not offered while a task runs: there is nothing to remove yet or it would fight the task.
    canRemove: !!status && (status.installed || status.diskUsedMb > 0) && !taskRunning,
    confirmRemove: ui.confirmRemove && !taskRunning,
    freedText: status && status.diskUsedMb > 0 ? `Frees about ${formatBytes(status.diskUsedMb * 1_000_000)}` : null,
  };

  const piper = engineMode === 'piper' ? { text: '', action: null } : { text: 'Pocket is your voice right now.', action: { id: 'use-piper', label: 'Use Piper again' } as Action };

  if (selectedCard !== 'pocket') return { summary, cards, notice, flow: null, piper, footer };

  // ---- Pocket flow ----
  // The last finished task stays in the status until the next action: only a running, failed or stopped one is shown.
  const task = status?.task && status.task.status !== 'done' ? status.task : null;
  const partial = status?.partialBytes ?? 0;
  const live = engineMode === 'active' || engineMode === 'pending';

  let current: 1 | 2 | 3 | null = !installed ? 1 : !haveModel || ui.changeModel ? 2 : 3;
  if (task) current = task.kind === 'install' ? 1 : task.kind === 'download' ? 2 : current;
  // Pocket is live: every step is done and the voices fold away behind "Change voice".
  const finished = live && haveModel && !task && !ui.changeModel && !ui.changeVoice;
  if (finished) current = null;

  let body: Body | null = null;
  let primary: Action | null = null;
  const secondary: Action[] = [];

  const stopped = !task && ui.cancelled && ((ui.cancelled.kind === 'install' && state === 'not_installed') || (ui.cancelled.kind !== 'install' && state === 'installed_no_model'));
  const gone = { phase: '', status: 'cancelled' as const, cancellable: false, freedBytes: null, percent: null, estimated: false, etaS: null, elapsedS: 0 };
  const remembered: PocketTask | null = !task && stopped && ui.cancelled
    ? { ...gone, kind: ui.cancelled.kind, doneBytes: ui.cancelled.doneBytes, totalBytes: ui.cancelled.totalBytes }
    : !task && state === 'installed_no_model' && partial > 0 ? { ...gone, kind: 'download', doneBytes: partial, totalBytes: pickedCopy.diskMb * 1_000_000 } : null;
  const shownTask = task ?? remembered;
  if (remembered) current = remembered.kind === 'install' ? 1 : 2;

  if (shownTask && status) {
    body = { kind: 'task', box: taskBox(shownTask) };
  } else if (current === 1) {
    if (status?.canInstall !== false) { body = { kind: 'install', text: nb(`Pocket needs a one-time add-on (about ${ADDON_MB} MB, about a minute). Everything stays on this computer.`), canInstall: true, command: null }; primary = { id: 'install', label: 'Install add-on' }; }
    else { body = { kind: 'install', text: status?.installBlocker ?? BLOCKER_FALLBACK, canInstall: false, command: SETUP_COMMAND }; }
  } else if (current === 2) {
    const options: ModelOption[] = models.map((m) => ({ id: m.copy.id, name: m.copy.name, note: m.copy.note, diskText: nb(`${m.copy.diskMb} MB download`), ramText: nb(`about ${gb(m.copy.ramMb)} of memory while it speaks`), recommended: m.copy.id === recommended, checked: m.copy.id === pickedModel }));
    body = { kind: 'models', options, warning: memoryWarning(status, pickedCopy.id) };
    primary = { id: 'download', label: `Download (${pickedCopy.name}, ${pickedCopy.diskMb} MB)` };
    if (ui.changeModel) secondary.push({ id: 'keep-model', label: `Keep ${modelCopy(downloaded)?.name ?? 'current model'}` });
  } else if (current === 3) {
    const chosen = (live ? tts.voice : ui.pickedVoice ?? status?.voice ?? tts.voice) || null;
    const chips = voiceChips(status, chosen, sample);
    if (live) secondary.push({ id: 'keep-voice', label: 'Done' });
    else if (engineMode === 'piper' && chosen) primary = { id: 'use-pocket', label: 'Use Pocket voice' };
    if (!live && engineMode !== 'fallback') secondary.push({ id: 'change-model', label: 'Change model' });
    body = { kind: 'voices', voices: chips, hint: chosen ? 'Tap a name to pick it, ▷ to hear it. A check mark shows your pick.' : 'Pick a voice to use Pocket. Tap a name to pick it, ▷ to hear it.', warning: memoryWarning(status, downloaded ?? pickedCopy.id), sampleError: sample.status === 'error' ? (sample.message ?? 'The sample could not play.') : null };
  } else {
    secondary.push({ id: 'change-voice', label: 'Change voice' }, { id: 'change-model', label: 'Change model' }, { id: 'use-piper', label: 'Use Piper again' });
  }
  // While a removal is being confirmed there is nothing else to press.
  if (footer.confirmRemove) primary = null;

  const stepSummary = (id: 1 | 2 | 3): string | null => {
    if (id === 1) return null; // "Done" says it
    if (id === 2) { if (!haveModel) return null; const c = modelCopy(downloaded); return c ? nb(`${c.name} model, ${c.diskMb} MB`) : 'Model downloaded'; }
    return finished ? `Pocket, ${voiceName(tts.voice)}` : null;
  };
  let nexts = 0;
  const steps: Step[] = ([1, 2, 3] as const).map((id) => {
    const status3 = current === null ? 'done' : id < current ? 'done' : id === current ? 'now' : 'next';
    const stateWord = status3 === 'next' ? (nexts++ === 0 ? 'Next' : 'Later') : '';
    return { id, title: id === 1 ? 'Install the add-on' : id === 2 ? 'Choose a model and download it' : 'Choose a voice and use it', status: status3, stateWord, summary: status3 === 'done' ? stepSummary(id) : null };
  });
  return { summary, cards, notice, flow: { steps, body, primary, secondary, warning: finished ? memoryWarning(status, downloaded ?? pickedCopy.id) : null }, piper, footer };
}
